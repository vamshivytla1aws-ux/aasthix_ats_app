import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { query: (...args: unknown[]) => mockQuery(...args) },
}));

vi.mock("@/lib/rbac", () => ({
  requirePermission: vi.fn().mockResolvedValue({
    ok: true,
    access: { user_id: 1, role: "admin", permissions: { "analytics.view": true } },
  }),
}));

import { predictOfferOutcome } from "@/lib/offers/riskPredictor";
import { triageInboundWhatsApp } from "@/lib/whatsapp/intentTriage";
import { getForecastFillDates, getStageBottlenecks } from "@/lib/phase3/forecast";
import { findSilverMedalists } from "@/lib/recruiter/silverMedalists";
import { GET as getForecast } from "@/app/api/intelligence/forecast/route";

describe("Batch 2 — Recruiting Intelligence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("predictOfferOutcome handles signed, declining, comp gap, viewed staleness, and WhatsApp engagement", () => {
    const now = new Date("2026-12-27T12:00:00Z");

    expect(predictOfferOutcome({ status: "signed", now }).accept_probability).toBe(100);
    expect(predictOfferOutcome({ status: "declined", now }).accept_probability).toBe(0);

    const strong = predictOfferOutcome({
      status: "viewed",
      ctc_annual: 2_200_000,
      expected_salary: 2_000_000,
      notice_period: "15 days",
      viewed_at: "2026-12-27T08:00:00Z",
      last_inbound_whatsapp_at: "2026-12-27T09:00:00Z",
      now,
    });
    expect(strong.accept_probability).toBeGreaterThanOrEqual(85);
    expect(strong.ghost_risk).toBe("low");

    const risky = predictOfferOutcome({
      status: "sent",
      ctc_annual: 1_200_000,
      expected_salary: 1_800_000,
      notice_period: "90 days",
      sent_at: "2026-12-23T00:00:00Z",
      expiry_date: "2026-12-28T00:00:00Z",
      now,
    });
    expect(risky.ghost_risk).toBe("high");
    expect(risky.accept_probability).toBeLessThan(45);
    expect(risky.nudges.length).toBeGreaterThan(0);

    const unpaidIntern = predictOfferOutcome({
      status: "draft",
      offer_kind: "internship",
      monthly_stipend: 0,
      now,
    });
    expect(unpaidIntern.factors.some((f) => f.toLowerCase().includes("unpaid"))).toBe(true);
  });

  it("triageInboundWhatsApp classifies intents accurately and returns smart reply chips", () => {
    const resch = triageInboundWhatsApp("Sorry, I can't make it tomorrow, can we reschedule?", {
      candidateName: "Ananya Sharma",
      jobTitle: "SDE2",
    });
    expect(resch.intent).toBe("reschedule_request");
    expect(resch.tone).toBe("amber");
    expect(resch.suggested_replies.some((r) => r.includes("Ananya"))).toBe(true);

    const conf = triageInboundWhatsApp("Yes, confirmed! I'll be there.", { candidateName: "Rohan" });
    expect(conf.intent).toBe("confirm_interview");
    expect(conf.tone).toBe("emerald");

    const stop = triageInboundWhatsApp("STOP");
    expect(stop.intent).toBe("opt_out");

    const sal = triageInboundWhatsApp("What is the CTC budget for this role?");
    expect(sal.intent).toBe("salary_query");

    const withdraw = triageInboundWhatsApp("I have accepted another offer, please withdraw my application.");
    expect(withdraw.intent).toBe("withdraw");
  });

  it("forecast computes stage bottlenecks from application_stage_history and serves GET /api/intelligence/forecast", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        { from_stage: "Applied", to_stage: "Screening", transitions: 12, median_days: 3.5, p90_days: 7.2 },
        { from_stage: "Screening", to_stage: "Interview", transitions: 8, median_days: 6.4, p90_days: 14.1 },
      ],
      rowCount: 2,
    });

    const bottlenecks = await getStageBottlenecks();
    expect(bottlenecks).toHaveLength(2);
    expect(bottlenecks[0].is_bottleneck).toBe(false);
    expect(bottlenecks[1].is_bottleneck).toBe(true);

    mockQuery
      .mockResolvedValueOnce({
        rows: [{ from_stage: "Applied", to_stage: "Interview", transitions: 6, median_days: 8, p90_days: 15 }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [{ id: 10, title: "SDE2", open_positions: 2, total_apps: 14, interview_count: 3, selected_count: 0, oldest_update: "2026-12-01T00:00:00Z" }],
        rowCount: 1,
      });

    const fill = await getForecastFillDates({ sourcing_uplift: 10 });
    expect(fill.historical_cycle_days).toBe(8);
    expect(fill.rows[0].model_source).toBe("stage_history_percentiles");

    mockQuery
      .mockResolvedValueOnce({ rows: [{ interview_count: 4, selected_count: 1, applied_count: 10 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 1, full_name: "Rec A", active_load: 5 }], rowCount: 1 });

    const res = await getForecast(new Request("http://localhost/api/intelligence/forecast"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.overview).toBeDefined();
    expect(body.fill_dates).toBeDefined();
    expect(body.capacity).toBeDefined();
  });

  it("findSilverMedalists sorts by score hint and handles missing tables gracefully", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 2,
      rows: [
        { candidate_id: 2, full_name: "Second", last_job_id: 5, last_job_title: "QA", last_reason: "Position filled", score_hint: 78, updated_at: "2026-11-01" },
        { candidate_id: 1, full_name: "Top", last_job_id: 6, last_job_title: "SDE2", last_reason: "Budget freeze", score_hint: 92, updated_at: "2026-11-10" },
      ],
    });
    const list = await findSilverMedalists(1, { hasTeamTable: true });
    expect(list[0].full_name).toBe("Top");
    expect(list[0].score_hint).toBe(92);

    mockQuery.mockRejectedValueOnce(new Error("relation missing"));
    expect(await findSilverMedalists(1)).toEqual([]);
  });
});

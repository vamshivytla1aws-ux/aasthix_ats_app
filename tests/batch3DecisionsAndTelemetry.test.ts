import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { query: (...args: unknown[]) => mockQuery(...args) },
}));

import { buildPanelSynthesis } from "@/lib/phase3/evidenceSynthesizer";
import { computeRebalanceSuggestions } from "@/lib/recruiter/leaveRebalancer";
import { listSloMetrics, recomputeDrift } from "@/lib/phase4/service";

describe("Batch 3 — Decisions, Leave-Aware Rebalancer & Real Governance Telemetry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("buildPanelSynthesis detects consensus, split-panel contradictions, AI divergence, and redacts client comment PII", () => {
    const strong = buildPanelSynthesis({
      applicationId: 10,
      scorecards: [
        {
          recommendation: "strong_hire",
          overall_rating: 4.5,
          competencies: [{ key: "arch", label: "Architecture", score: 5 }],
        },
        {
          recommendation: "hire",
          overall_rating: 4,
          competencies: [{ key: "arch", label: "Architecture", score: 4 }],
        },
      ],
      screeningScore: 88,
      aiInterviewScore: 82,
    });
    expect(strong.consensus).toBe("strong_hire");
    expect(strong.contradictions).toHaveLength(0);

    const split = buildPanelSynthesis({
      applicationId: 11,
      scorecards: [
        {
          recommendation: "strong_hire",
          overall_rating: 5,
          competencies: [{ key: "sys", label: "System Design", score: 5 }],
        },
        {
          recommendation: "reject",
          overall_rating: 2,
          competencies: [{ key: "sys", label: "System Design", score: 2 }],
        },
      ],
      aiInterviewScore: 85,
      clientDecision: "reject",
      clientComment: "Call candidate at 9876543210 or test@example.com",
    });
    expect(split.consensus).toBe("mixed");
    expect(split.contradictions.length).toBeGreaterThanOrEqual(2);
    expect(split.competency_gaps.some((g) => g.includes("System Design"))).toBe(true);
    expect(split.summary).not.toContain("9876543210");
    expect(split.summary).not.toContain("test@example.com");
  });

  it("computeRebalanceSuggestions flags recruiters on approved leave and selects lowest-load available peer", () => {
    const suggestions = computeRebalanceSuggestions(
      [
        { user_id: 1, full_name: "Alice (Leave)", active_load: 12, urgent_interviews: 3 },
        { user_id: 2, full_name: "Bob", active_load: 9, urgent_interviews: 1 },
        { user_id: 3, full_name: "Charlie", active_load: 4, urgent_interviews: 0 },
      ],
      new Map([[1, { status: "approved", end_date: "2026-12-30" }]])
    );
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].from_user_id).toBe(1);
    expect(suggestions[0].suggested_to_user_id).toBe(3);
    expect(suggestions[0].suggested_to_name).toBe("Charlie");
    expect(suggestions[0].urgent_interviews).toBe(3);
  });

  it("listSloMetrics and recomputeDrift compute real SQL telemetry instead of hardcoded seeds", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ total: 20, failed: 1, p95_latency_ms: 8500 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ total: 100, failed: 2 }], rowCount: 1 })
      .mockResolvedValue({ rows: [], rowCount: 0 });

    const slo = await listSloMetrics();
    expect(slo.some((m) => m.metric_key === "queue_job_success_rate" && m.current_value === 0.95)).toBe(true);
    expect(slo.some((m) => m.metric_key === "ai_match_latency_ms_p95" && m.current_value === 8500)).toBe(true);
    expect(slo.some((m) => m.metric_key === "cron_error_rate" && m.current_value === 0.02)).toBe(true);

    mockQuery.mockReset();
    mockQuery
      .mockResolvedValueOnce({ rows: [{ sample_size: 40, avg_delta: 0.14 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ sample_size: 10, overrides: 2 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [
          { workflow_key: "candidate_matching", model_version: "hybrid-rerank", drift_score: 0.14, signal: { sample_size: 40 }, created_at: "2026-12-27T00:00:00Z" },
          { workflow_key: "ai_interviews", model_version: "evaluation-rubric", drift_score: 0.2, signal: { sample_size: 10, overrides: 2 }, created_at: "2026-12-27T00:00:00Z" },
        ],
        rowCount: 2,
      });

    const drift = await recomputeDrift();
    expect(drift).toHaveLength(2);
    expect(drift[0].model_version).toBe("hybrid-rerank");
    expect(drift[1].drift_score).toBe(0.2);
  });
});

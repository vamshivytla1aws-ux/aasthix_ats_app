import { describe, expect, it } from "vitest";
import { buildHrmsAnomalies } from "@/lib/hrms/anomalyDetector";
import { computeReceivableAging } from "@/lib/finance/insights";

describe("Batch 4 — Cross-System OS (HRMS Anomalies & BigInt-Safe Finance Insights)", () => {
  it("buildHrmsAnomalies prioritizes critical expiring docs, stale approvals, and payroll variance", () => {
    const empty = buildHrmsAnomalies({
      expiringDocs30d: 0,
      stalePendingApprovals: 0,
      payrollDeltaPct: 3,
      attendanceCorrectionSpike: 1,
      missingManager: 0,
    });
    expect(empty).toHaveLength(0);

    const alerts = buildHrmsAnomalies({
      expiringDocs30d: 4,
      stalePendingApprovals: 6,
      payrollDeltaPct: 32.5,
      attendanceCorrectionSpike: 7,
      missingManager: 2,
    });
    expect(alerts.map((a) => a.id)).toEqual([
      "docs-expiring",
      "stale-approvals",
      "payroll-variance",
      "correction-spike",
      "missing-manager",
    ]);
    expect(alerts[0].severity).toBe("critical");
    expect(alerts[2].title).toContain("+32.5%");
  });

  it("computeReceivableAging computes exact BigInt paise buckets and ignores settled invoices", () => {
    const now = new Date("2026-12-27T00:00:00Z");
    const result = computeReceivableAging(
      [
        // Fully settled -> ignored
        { amount_minor: "500000", settled_minor: "500000", due_date: "2026-12-01" },
        // Current (due in future)
        { amount_minor: "100000", settled_minor: "25000", due_date: "2027-01-10" },
        // 1-30d overdue (10 days)
        { amount_minor: "200000", settled_minor: "0", due_date: "2026-12-17" },
        // 31-60d overdue (45 days)
        { amount_minor: "300000", settled_minor: "100000", due_date: "2026-11-12" },
        // 61+d overdue (90 days) — exact huge BigInt paise check
        { amount_minor: "9007199254740993", settled_minor: "1", due_date: "2026-09-28" },
      ],
      now
    );

    expect(result.buckets[0]).toMatchObject({ bucket: "Current", amount_minor: "75000", count: 1 });
    expect(result.buckets[1]).toMatchObject({ bucket: "1-30d", amount_minor: "200000", count: 1 });
    expect(result.buckets[2]).toMatchObject({ bucket: "31-60d", amount_minor: "200000", count: 1 });
    expect(result.buckets[3]).toMatchObject({ bucket: "61+d", amount_minor: "9007199254740992", count: 1 });
    // Exact string sum without IEEE-754 drift!
    expect(result.total_outstanding_minor).toBe("9007199255215992");
  });
});

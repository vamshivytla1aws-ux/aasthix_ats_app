import { beforeEach, describe, it, expect, vi } from "vitest";
vi.mock("@/lib/db", () => ({
  query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
}));
vi.mock("@/lib/salary/payrollQueue", () => ({
  queuePayrollItem: vi.fn(async () => {}),
}));
import { query } from "@/lib/db";
import { queuePayrollItem } from "@/lib/salary/payrollQueue";
import { POST } from "@/app/api/cron/payslips-monthly/route";
const request = (body: unknown, secret = "test-secret") =>
  new Request("http://localhost/api/cron/payslips-monthly", {
    method: "POST",
    headers: { authorization: "Bearer " + secret },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "test-secret");
});
describe("reviewed scheduled payroll", () => {
  it("requires the cron credential", async () => {
    expect((await POST(request({ batchId: 1 }, "wrong"))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it("blocks unreviewed month-wide automatic generation", async () => {
    expect((await POST(request({ month: 7, year: 2026 }))).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
  it("queues only persisted reviewed items, leaving successful PDFs alone", async () => {
    vi.mocked(query).mockResolvedValue({
      rows: [{ id: 7, attempts: 0 }],
      rowCount: 1,
    } as any);
    expect(await (await POST(request({ batchId: 5 }))).json()).toMatchObject({
      batchId: 5,
      queued: 1,
    });
    expect(queuePayrollItem).toHaveBeenCalledWith(7, 0);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("status='queued'"),
      [5],
    );
  });
  it("reports queue failure without creating or overwriting PDFs", async () => {
    vi.mocked(query).mockResolvedValue({
      rows: [{ id: 8, attempts: 0 }],
      rowCount: 1,
    } as any);
    vi.mocked(queuePayrollItem).mockRejectedValueOnce(
      new Error("Queue unavailable"),
    );
    expect((await POST(request({ batchId: 5 }))).status).toBe(503);
    expect(
      vi
        .mocked(query)
        .mock.calls.every(([sql]) => sql.startsWith("SELECT") || sql.includes("cron_job_runs")),
    ).toBe(true);
  });
});

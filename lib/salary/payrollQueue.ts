import { Queue, Worker } from "bullmq";
import { getBullConnection } from "@/lib/queue/connection";
import { query } from "@/lib/db";
import { loadUserAccess } from "@/lib/rbac";
import { generatePayslipForAccess } from "./generatePayslip";
const name = "hrms-payroll-payslips-v1";
let queue: Queue | null = null;
export function getPayrollQueue() {
  if (!process.env.REDIS_URL)
    throw new Error(
      "The payroll queue is not configured. Existing payslips remain available.",
    );
  const connection = getBullConnection();
  if (!connection) throw new Error("Payroll queue unavailable.");
  return (queue ??= new Queue(name, { connection }));
}
export async function queuePayrollItem(id: number, attempt = 0) {
  await getPayrollQueue().add(
    "generate",
    { id },
    {
      jobId: `payroll-${id}-${attempt}`,
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    },
  );
}
export async function processPayrollItem(id: number) {
  const row = (
    await query(
      `SELECT i.*,b.actor_id,b.month,b.year FROM hrms_payroll_batch_items i JOIN hrms_payroll_batches b ON b.id=i.batch_id WHERE i.id=$1`,
      [id],
    )
  ).rows[0];
  if (!row || row.status === "success") return;
  const access = await loadUserAccess(Number(row.actor_id));
  if (
    !access ||
    access.role === "employee" ||
    !access.permissions["salary.manage"] ||
    !access.permissions["payroll.run"]
  ) {
    await query(
      "UPDATE hrms_payroll_batch_items SET status='failed',error='Payroll permissions were revoked.',updated_at=NOW() WHERE id=$1",
      [id],
    );
    throw new Error("Payroll permissions were revoked.");
  }
  const claimed = await query(
    "UPDATE hrms_payroll_batch_items SET status='processing',attempts=attempts+1,error=NULL,updated_at=NOW() WHERE id=$1 AND (status='queued' OR status='failed' OR (status='processing' AND updated_at < NOW() - INTERVAL '10 minutes'))",
    [id],
  );
  if (!claimed.rowCount) return;
  try {
    const response = await generatePayslipForAccess(
      new Request("http://payroll.internal/generate", {
        method: "POST",
        body: JSON.stringify({
          ...row.input,
          employeeId: Number(row.employee_id),
          month: Number(row.month),
          year: Number(row.year),
          preview: false,
          previewHash: row.preview_hash,
        }),
      }),
      access,
    );
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Payroll generation failed.");
    let issued = (
      await query(
        "SELECT to_jsonb(p)-'pdf_blob' AS snapshot,p.pdf_blob FROM payslips p WHERE p.id=$1 AND p.calculation_snapshot->>'hash'=$2",
        [result.payslipId, result.hash],
      )
    ).rows[0];
    if (!issued)
      issued = (
        await query(
          "SELECT original_record AS snapshot,pdf_blob FROM hrms_payslip_revisions WHERE payslip_id=$1 AND original_record->'calculation_snapshot'->>'hash'=$2 ORDER BY id DESC LIMIT 1",
          [result.payslipId, result.hash],
        )
      ).rows[0];
    if (!issued?.pdf_blob)
      throw new Error(
        "Generated PDF snapshot could not be verified. Retry this item.",
      );
    await query(
      "UPDATE hrms_payroll_batch_items SET status='success',payslip_id=$2,result_snapshot=$3::jsonb,pdf_blob=$4,error=NULL,updated_at=NOW() WHERE id=$1 AND status<>'success'",
      [id, result.payslipId, JSON.stringify(issued.snapshot), issued.pdf_blob],
    );
  } catch (e) {
    await query(
      "UPDATE hrms_payroll_batch_items SET status='failed',error=$2,updated_at=NOW() WHERE id=$1 AND status<>'success'",
      [id, e instanceof Error ? e.message : "Payroll failed."],
    );
    throw e;
  }
}
export function startPayrollWorker() {
  if (!process.env.REDIS_URL) {
    console.warn("[payroll] Redis not configured; payroll queue not started.");
    return null;
  }
  const connection = getBullConnection();
  if (!connection) return null;
  const worker = new Worker(
    name,
    async (job) => processPayrollItem(Number(job.data.id)),
    { connection, concurrency: 2 },
  );
  worker.on("error", (e) => console.error("[payroll]", e.message));
  worker.on("failed", (_job, e) =>
    console.error("[payroll] employee item failed", e.message),
  );
  return worker;
}

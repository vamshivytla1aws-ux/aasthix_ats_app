import { query } from "@/lib/db";

export type AgingBucket = {
  bucket: "Current" | "1-30d" | "31-60d" | "61+d";
  amount_minor: string; // Exact BigInt paise string
  amount_rupees: number; // Safe display value for charts
  count: number;
};

export type FinanceInsightsPayload = {
  as_of: string;
  receivable_aging: AgingBucket[];
  total_outstanding_minor: string;
  total_outstanding_rupees: number;
  unbilled_selected_hires: number;
  upcoming_renewals_45d: Array<{ id: number; name: string; agreement_end_date: string }>;
};

/**
 * Pure BigInt-safe aging bucket calculator for Finance receivables (`kind = 'invoice'`).
 * Never uses floating-point arithmetic for ledger totals.
 */
export function computeReceivableAging(
  docs: Array<{ amount_minor: string | number | bigint; settled_minor: string | number | bigint; due_date: string | Date }>,
  now = new Date()
): { buckets: AgingBucket[]; total_outstanding_minor: string; total_outstanding_rupees: number } {
  const sums: Record<AgingBucket["bucket"], bigint> = {
    Current: BigInt(0),
    "1-30d": BigInt(0),
    "31-60d": BigInt(0),
    "61+d": BigInt(0),
  };
  const counts: Record<AgingBucket["bucket"], number> = {
    Current: 0,
    "1-30d": 0,
    "31-60d": 0,
    "61+d": 0,
  };

  let total = BigInt(0);
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  for (const doc of docs) {
    const gross = BigInt(String(doc.amount_minor ?? "0"));
    const settled = BigInt(String(doc.settled_minor ?? "0"));
    const open = gross - settled;
    if (open <= BigInt(0)) continue;

    const due = doc.due_date instanceof Date ? doc.due_date : new Date(doc.due_date);
    const dueUtc = Number.isNaN(due.getTime())
      ? todayUtc
      : Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
    const overdueDays = Math.floor((todayUtc - dueUtc) / (1000 * 60 * 60 * 24));

    const key: AgingBucket["bucket"] =
      overdueDays <= 0
        ? "Current"
        : overdueDays <= 30
          ? "1-30d"
          : overdueDays <= 60
            ? "31-60d"
            : "61+d";

    sums[key] += open;
    counts[key] += 1;
    total += open;
  }

  const order: AgingBucket["bucket"][] = ["Current", "1-30d", "31-60d", "61+d"];
  const buckets: AgingBucket[] = order.map((bucket) => ({
    bucket,
    amount_minor: sums[bucket].toString(),
    amount_rupees: Number(sums[bucket]) / 100,
    count: counts[bucket],
  }));

  return {
    buckets,
    total_outstanding_minor: total.toString(),
    total_outstanding_rupees: Number(total) / 100,
  };
}

export async function getFinanceInsights(): Promise<FinanceInsightsPayload> {
  const now = new Date();
  let invoiceDocs: Array<{ amount_minor: string; settled_minor: string; due_date: string }> = [];

  try {
    const res = await query(
      `SELECT d.amount_minor::text AS amount_minor,
              d.due_date::text AS due_date,
              COALESCE(
                (SELECT SUM(s.amount_minor)::text
                 FROM finance_settlements s
                 WHERE s.document_id = d.id AND s.reversed_by_voucher_id IS NULL),
                '0'
              ) AS settled_minor
       FROM finance_billing_documents d
       WHERE d.kind = 'invoice'`
    );
    invoiceDocs = res.rows as typeof invoiceDocs;
  } catch {
    invoiceDocs = [];
  }

  const aging = computeReceivableAging(invoiceDocs, now);

  let unbilledSelectedHires = 0;
  try {
    const unbilledRes = await query(
      `SELECT COUNT(*)::int AS cnt
       FROM applications a
       WHERE a.stage = 'Selected'
         AND NOT EXISTS (
           SELECT 1 FROM placement_fees pf
           WHERE pf.application_id = a.id AND pf.status <> 'cancelled'
         )`
    );
    unbilledSelectedHires = Number((unbilledRes.rows[0] as { cnt?: number } | undefined)?.cnt || 0);
  } catch {
    unbilledSelectedHires = 0;
  }

  let upcomingRenewals: Array<{ id: number; name: string; agreement_end_date: string }> = [];
  try {
    const renRes = await query(
      `SELECT id, name, agreement_end_date::text AS agreement_end_date
       FROM vendors
       WHERE agreement_end_date IS NOT NULL
         AND agreement_end_date BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '45 days'
       ORDER BY agreement_end_date ASC
       LIMIT 6`
    );
    upcomingRenewals = (renRes.rows as Array<{ id: number; name: string; agreement_end_date: string }>).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      agreement_end_date: String(r.agreement_end_date).slice(0, 10),
    }));
  } catch {
    upcomingRenewals = [];
  }

  return {
    as_of: now.toISOString(),
    receivable_aging: aging.buckets,
    total_outstanding_minor: aging.total_outstanding_minor,
    total_outstanding_rupees: aging.total_outstanding_rupees,
    unbilled_selected_hires: unbilledSelectedHires,
    upcoming_renewals_45d: upcomingRenewals,
  };
}

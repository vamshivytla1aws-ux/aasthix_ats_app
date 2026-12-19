"use client";

import type { ReactNode } from "react";
import { UI } from "@/lib/ui";
import { Card, displayDate, rupees, Table, type Data } from "./BookControls";

const labels: Record<string, string> = {
  partner_investment: "Partner investment",
  company_account_entry: "Company account entry",
  company_inflow: "Statement deposit",
  company_expense: "Statement withdrawal",
  direct_others_account_entry: "Direct / others entry",
  expense: "Shared expense",
  reconciliation_adjustment: "Reconciliation adjustment",
};

export default function OriginalFinanceHistory({
  rows,
  partners,
  exportUrl,
  showAllocation,
}: {
  rows: Data["reviews"];
  partners: Data["partners"];
  exportUrl: string;
  showAllocation?: number;
}) {
  const names = new Map(partners.map((partner) => [partner.id, partner.name]));
  const partnerName = (id: unknown): ReactNode =>
    names.get(Number(id)) ?? String(id ?? "");
  return (
    <Card title="Imported original transactions">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">
          {rows.length} rows in this view. Each source entry appears with its
          original amount and type.
        </p>
        <a href={exportUrl} className={UI.secondaryButton}>
          Download all original rows (JSON)
        </a>
      </div>
      <Table
        headers={[
          "Original date",
          "Description",
          "Original type",
          "Partner / paid by",
          "Original direction",
          "Original amount",
          ...(showAllocation ? ["Amount paid by this partner"] : []),
          "Source ID",
        ]}
        rows={[...rows]
          .sort(
            (a, b) =>
              String(b.original.tx_date).localeCompare(
                String(a.original.tx_date),
              ) || Number(b.source_id) - Number(a.source_id),
          )
          .map(({ source_id, original }) => {
            const payments: Array<{ partnerId: number; amountMinor: number }> =
              original.payments_json || [];
            const payers = payments.map(
              (payment) =>
                `${partnerName(payment.partnerId)} · ${rupees(payment.amountMinor)}`,
            );
            const direction =
              original.account_entry_type ||
              (original.kind === "company_inflow"
                ? "credit"
                : original.kind === "company_expense"
                  ? "debit"
                  : "");
            return [
              displayDate(original.tx_date),
              original.description,
              labels[original.kind] || original.kind,
              payers.length
                ? payers.join(", ")
                : partnerName(original.partner_id),
              direction === "credit"
                ? "Credit"
                : direction === "debit"
                  ? "Debit"
                  : direction,
              original.currency === "INR"
                ? rupees(original.total_minor)
                : `${original.currency} ${(Number(original.total_minor) / 100).toFixed(2)}`,
              ...(showAllocation
                ? [
                    rupees(
                      payments
                        .filter((p) => Number(p.partnerId) === showAllocation)
                        .reduce((sum, p) => sum + Number(p.amountMinor), 0),
                    ),
                  ]
                : []),
              source_id,
            ];
          })}
      />
    </Card>
  );
}

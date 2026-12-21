"use client";
import React from "react";
import useSWR from "swr";
import { UI } from "@/lib/ui";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { apiFetchJson } from "@/lib/apiClient";
import { getMonthDays } from "@/lib/salary/monthDays";
type Row = {
  employeeId: number;
  paidDays: number;
  lopDays: number;
  daysConfirmed: boolean;
  correctionReason: string;
  actualNetPaid?: number;
  selected: boolean;
};
type Preview = {
  employeeId: number;
  ready: boolean;
  previewHash?: string;
  error?: string;
  calculation?: {
    grossMonthlySalary: number;
    totalMonthlyDeductions: number;
    netMonthlySalary: number;
  };
};
export default function PayrollBatch() {
  const [month, setMonth] = React.useState(
      new Date().toISOString().slice(0, 7),
    ),
    [rows, setRows] = React.useState<Record<number, Row>>({}),
    [preview, setPreview] = React.useState<Preview[]>([]),
    [batchId, setBatchId] = React.useState(0),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  const key = React.useRef("");
  if (!key.current) key.current = crypto.randomUUID();
  const { data } = useSWR<{ employees: { id: number; full_name: string }[] }>(
    "/api/hrms/ctc",
    dashboardFetcher,
  );
  const { data: batch, error: batchError, mutate } = useSWR<{
    items: {
      id: number;
      employee_id: number;
      full_name: string;
      status: string;
      error: string | null;
      payslip_id: number | null;
    }[];
  }>(
    batchId ? "/api/hrms/payroll/batches?id=" + batchId : null,
    dashboardFetcher,
    {
      refreshInterval: (latest) =>
        batchId && (!latest || latest.items?.some((i) => i.status === "queued" || i.status === "processing"))
          ? 3000
          : 0,
    },
  );
  const history = useSWR<{
    batches: {
      id: number;
      month: number;
      year: number;
      completed: string;
      total: string;
    }[];
  }>("/api/hrms/payroll/batches", dashboardFetcher);
  function edit(id: number, value: Partial<Row>) {
    setRows((old) => ({
      ...old,
      [id]: {
        ...(old[id] ?? {
          employeeId: id,
          paidDays: 0,
          lopDays: 0,
          daysConfirmed: false,
          correctionReason: "",
          selected: false,
        }),
        ...value,
      },
    }));
    setPreview([]);
    key.current = crypto.randomUUID();
  }
  async function act(action: "preview" | "generate") {
    setBusy(true);
    setError("");
    try {
      const [year, m] = month.split("-").map(Number);
      const items = Object.values(rows)
        .filter((r) => r.selected)
        .map(({ selected, ...r }) => ({
          ...r,
          previewHash: preview.find((p) => p.employeeId === r.employeeId)
            ?.previewHash,
        }));
      const result = await apiFetchJson<{
        items?: Preview[];
        batchId?: number;
      }>("/api/hrms/payroll/batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          year,
          month: m,
          items,
          retryKey: key.current,
        }),
      });
      if (result.items) setPreview(result.items);
      if (result.batchId) {
        setBatchId(result.batchId);
        void history.mutate();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to process batch.");
    } finally {
      setBusy(false);
    }
  }
  const totals = preview.reduce(
    (t, p) => ({
      gross: t.gross + (p.calculation?.grossMonthlySalary || 0),
      deductions: t.deductions + (p.calculation?.totalMonthlyDeductions || 0),
      net: t.net + (p.calculation?.netMonthlySalary || 0),
    }),
    { gross: 0, deductions: 0, net: 0 },
  );
  return (
    <section
      className={UI.card + " p-4 mb-5"}
      aria-label="Review and generate selected payslips"
    >
      <h2 className="font-semibold text-lg">
        Review and generate selected payslips
      </h2>
      <p className="my-2 text-sm">
        Choose the salary month, confirm each selected employee’s eligible days
        and absence, then preview. Missing attendance is not treated as absence.
        Correct attendance through the existing Attendance page.
      </p>
      <label className={UI.label}>
        Salary month
        <input
          className={UI.input}
          type="month"
          value={month}
          onChange={(e) => {
            setMonth(e.target.value);
            setRows({});
            setPreview([]);
            key.current = crypto.randomUUID();
          }}
        />
      </label>
      <div className="my-3 overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr>
              {[
                "Select",
                "Employee",
                "Eligible days",
                "Absent / unpaid",
                "Confirmed",
                "Correction reason (if replacing)",
                "Historical agreed amount paid (optional)",
                "Ready / result",
              ].map((h) => (
                <th className="p-2" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.employees.map((e) => {
              const r = rows[e.id],
                p = preview.find((p) => p.employeeId === e.id);
              return (
                <tr key={e.id}>
                  <td>
                    <input
                      aria-label={`Select ${e.full_name}`}
                      type="checkbox"
                      checked={r?.selected || false}
                      onChange={(v) =>
                        edit(e.id, { selected: v.target.checked })
                      }
                    />
                  </td>
                  <td className="p-2 whitespace-nowrap">{e.full_name}</td>
                  <td>
                    <input
                      aria-label={`Eligible days for ${e.full_name}`}
                      className={UI.input + " min-w-24"}
                      type="number"
                      min="0"
                      max={getMonthDays(
                        Number(month.slice(0, 4)),
                        Number(month.slice(5)),
                      )}
                      step="0.5"
                      value={r?.paidDays ?? ""}
                      onChange={(v) =>
                        edit(e.id, {
                          paidDays: Number(v.target.value),
                          daysConfirmed: false,
                        })
                      }
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`Absence for ${e.full_name}`}
                      className={UI.input + " min-w-24"}
                      type="number"
                      min="0"
                      step="0.5"
                      value={r?.lopDays ?? ""}
                      onChange={(v) =>
                        edit(e.id, {
                          lopDays: Number(v.target.value),
                          daysConfirmed: false,
                        })
                      }
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`Confirm days for ${e.full_name}`}
                      type="checkbox"
                      checked={r?.daysConfirmed || false}
                      onChange={(v) =>
                        edit(e.id, { daysConfirmed: v.target.checked })
                      }
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`Correction reason for ${e.full_name}`}
                      className={UI.input + " min-w-40"}
                      value={r?.correctionReason || ""}
                      onChange={(v) =>
                        edit(e.id, { correctionReason: v.target.value })
                      }
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`Historical agreed amount paid for ${e.full_name}`}
                      className={UI.input + " min-w-40"}
                      type="number"
                      min="0"
                      step="0.01"
                      value={r?.actualNetPaid ?? ""}
                      onChange={(v) =>
                        edit(e.id, {
                          actualNetPaid:
                            v.target.value === ""
                              ? undefined
                              : Number(v.target.value),
                        })
                      }
                    />
                  </td>
                  <td className="p-2 min-w-48">
                    {p
                      ? p.ready
                        ? `Ready · ₹${p.calculation?.netMonthlySalary.toLocaleString("en-IN")}`
                        : p.error
                      : "Not reviewed"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {preview.length > 0 && (
        <p className="my-3 font-semibold">
          Selected totals: gross ₹{totals.gross.toFixed(2)} · deductions ₹
          {totals.deductions.toFixed(2)} · net ₹{totals.net.toFixed(2)}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          className={UI.secondaryButton}
          disabled={busy}
          onClick={() => void act("preview")}
        >
          Preview selected employees
        </button>
        <button
          className={UI.primaryButton}
          disabled={busy || !preview.length || preview.some((p) => !p.ready)}
          onClick={() => void act("generate")}
        >
          Generate reviewed PDFs
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-red-700">
          {error}
        </p>
      )}
      {batchId > 0 && (
        <div className="mt-5">
          <h3 className="font-semibold">Batch {batchId}</h3>
          <div className="my-3 flex gap-3">
            <a
              className={UI.secondaryButton}
              href={`/api/hrms/payroll/batches?id=${batchId}&export=zip`}
            >
              Download successful PDFs ZIP
            </a>
            <a
              className={UI.secondaryButton}
              href={`/api/hrms/payroll/batches?id=${batchId}&export=csv`}
            >
              Export payroll CSV
            </a>
          </div>
          <ul className="space-y-2">
            {batch?.items.map((item) => (
              <li key={item.id}>
                {item.full_name}: {item.status}
                {item.error && " · " + item.error}
                {item.payslip_id && (
                  <a
                    className="ml-3 underline"
                    href={`/api/payslips/${item.payslip_id}/download`}
                  >
                    PDF
                  </a>
                )}
                {item.status === "failed" && (
                  <button
                    className="ml-3 underline"
                    onClick={async () => {
                      try {
                        await apiFetchJson("/api/hrms/payroll/batches", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "retry",
                            itemId: item.id,
                          }),
                        });
                        await mutate();
                      } catch (e) {
                        setError(
                          e instanceof Error ? e.message : "Retry failed.",
                        );
                      }
                    }}
                  >
                    Retry failed item
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="mt-4">
        <summary className="cursor-pointer">Recent payroll batches</summary>
        {history.data?.batches.map((b) => (
          <button
            className="m-2 underline"
            key={b.id}
            onClick={() => setBatchId(b.id)}
          >
            Batch {b.id} · {b.year}-{String(b.month).padStart(2, "0")} ·{" "}
            {b.completed}/{b.total}
          </button>
        ))}
      </details>
    </section>
  );
}

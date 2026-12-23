"use client";

import React, { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { Laptop, Trash2 } from "lucide-react";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import StatusBadge from "@/components/enterprise/StatusBadge";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type AssetRow = {
  id: number;
  asset_tag: string;
  name: string;
  category: string;
  serial_number: string | null;
  status: "available" | "assigned" | "maintenance" | "retired";
  assigned_to_user_id: number | null;
  assigned_to_name?: string | null;
  purchase_date?: string | null;
  cost_inr?: number | null;
};

export default function AssetsPage() {
  const { data, error, isLoading, mutate } = useSWR<{ assets: AssetRow[]; can_manage: boolean }>(
    "/api/hrms/assets",
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const employeesSwr = useSWR<{ employees: Array<{ id: number; full_name: string }> }>(
    data?.can_manage ? "/api/hrms/employees" : null,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );

  const [assetTag, setAssetTag] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("laptop");
  const [serialNumber, setSerialNumber] = useState("");
  const [assignee, setAssignee] = useState("");
  const [cost, setCost] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  async function addAsset(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetchJson("/api/hrms/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asset_tag: assetTag,
          name,
          category,
          serial_number: serialNumber,
          assigned_to_user_id: assignee ? Number(assignee) : null,
          cost_inr: cost ? Number(cost) : null,
        }),
      });
      setAssetTag("");
      setName("");
      setSerialNumber("");
      setAssignee("");
      setCost("");
      setMsg("Asset added.");
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not add asset.");
    }
  }

  async function updateAsset(id: number, payload: Record<string, unknown>) {
    setMsg(null);
    try {
      await apiFetchJson("/api/hrms/assets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...payload }),
      });
      setMsg("Asset updated.");
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not update asset.");
    }
  }

  async function removeAsset(id: number) {
    setMsg(null);
    try {
      await apiFetchJson(`/api/hrms/assets?id=${id}`, { method: "DELETE" });
      setMsg("Asset deleted.");
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not delete asset.");
    }
  }

  const assets = data?.assets || [];
  const canManage = Boolean(data?.can_manage);

  return (
    <AccessGate permissionKey="employee_directory.view_self">
      <ModulePageFrame
        title="Asset Register"
        subtitle="Track company hardware, assignments, serial numbers, and returns."
        metrics={
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <Laptop className="h-3.5 w-3.5 text-indigo-600" />
            {assets.length} asset{assets.length === 1 ? "" : "s"}
          </span>
        }
        actions={
          <Link href="/hrms" className={UI.secondaryButton + " py-1.5 text-xs"}>
            ← HRMS Home
          </Link>
        }
      >
        <div className="space-y-4">
          {canManage ? (
            <form onSubmit={addAsset} className={UI.card + " p-5"}>
              <h2 className="text-sm font-semibold text-[var(--ats-text)]">Register asset</h2>
              <div className="mt-3 grid gap-3 md:grid-cols-6">
                <input value={assetTag} onChange={(e) => setAssetTag(e.target.value)} placeholder="Tag (AST-001)" className={UI.input + " text-xs"} required />
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Device name" className={UI.input + " text-xs"} required />
                <select value={category} onChange={(e) => setCategory(e.target.value)} className={UI.select + " text-xs"}>
                  <option value="laptop">Laptop</option>
                  <option value="monitor">Monitor</option>
                  <option value="phone">Phone</option>
                  <option value="accessory">Accessory</option>
                  <option value="software">Software</option>
                  <option value="other">Other</option>
                </select>
                <input value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} placeholder="Serial #" className={UI.input + " text-xs"} />
                <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={UI.select + " text-xs"}>
                  <option value="">Unassigned</option>
                  {(employeesSwr.data?.employees || []).map((emp) => (
                    <option key={emp.id} value={String(emp.id)}>{emp.full_name}</option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Cost ₹" className={UI.input + " text-xs"} />
                  <button type="submit" className={UI.primaryButton + " shrink-0 py-2 text-xs"}>Add</button>
                </div>
              </div>
              {msg ? <p className="mt-2 text-xs text-indigo-700">{msg}</p> : null}
            </form>
          ) : null}

          <div className={UI.card + " overflow-x-auto"}>
            {error ? (
              <div className="p-6 text-sm text-rose-600">Failed to load assets.</div>
            ) : isLoading ? (
              <div className="p-6 text-sm text-slate-500">Loading assets…</div>
            ) : (
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Tag</th>
                    <th className="px-4 py-3">Asset</th>
                    <th className="px-4 py-3">Serial</th>
                    <th className="px-4 py-3">Assigned to</th>
                    <th className="px-4 py-3">Status</th>
                    {canManage ? <th className="px-4 py-3 text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <tr key={asset.id} className="border-t border-[var(--ats-border)]">
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold">{asset.asset_tag}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium">{asset.name}</div>
                        <div className="text-xs capitalize text-[var(--ats-text-muted)]">{asset.category}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs">{asset.serial_number || "—"}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {canManage ? (
                          <select
                            value={asset.assigned_to_user_id ? String(asset.assigned_to_user_id) : ""}
                            onChange={(e) =>
                              void updateAsset(asset.id, {
                                assigned_to_user_id: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                            className="rounded border border-[var(--ats-border)] bg-white px-2 py-1 text-xs"
                          >
                            <option value="">Unassigned</option>
                            {(employeesSwr.data?.employees || []).map((emp) => (
                              <option key={emp.id} value={String(emp.id)}>{emp.full_name}</option>
                            ))}
                          </select>
                        ) : (
                          asset.assigned_to_name || "Unassigned"
                        )}
                      </td>
                      <td className="px-4 py-2.5"><StatusBadge status={asset.status} /></td>
                      {canManage ? (
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void updateAsset(asset.id, { status: asset.status === "maintenance" ? "available" : "maintenance" })}
                              className="text-xs text-indigo-600 hover:underline"
                            >
                              {asset.status === "maintenance" ? "Mark available" : "Maintenance"}
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${asset.asset_tag}`}
                              onClick={() => void removeAsset(asset.id)}
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                  {assets.length === 0 ? (
                    <tr>
                      <td colSpan={canManage ? 6 : 5} className="px-4 py-8 text-center text-sm text-[var(--ats-text-muted)]">
                        No assets recorded yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </ModulePageFrame>
    </AccessGate>
  );
}

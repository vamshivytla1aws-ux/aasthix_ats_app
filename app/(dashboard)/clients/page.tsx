"use client";

import React, { useMemo, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import useSWR from "swr";
import { useRouter } from "next/navigation";
import {
  Briefcase,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Lock,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import ClientModal, { type ClientContact, type ClientRow } from "@/components/ClientModal";
import AgreementExpiryCell from "@/components/AgreementExpiryCell";
import Toast from "@/components/Toast";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { csvSafeCell } from "@/lib/security";
import { useAuthSession } from "@/lib/useAuthSession";

type QuickPill = "all" | "active" | "due" | "expired" | "inactive";
type ClientSort = "renewal" | "recent" | "jobs" | "fees" | "name";

function initials(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CL";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatInr(amount: number | undefined): string {
  const val = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  return `₹${Math.round(val).toLocaleString("en-IN")}`;
}

function safeTelHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

export default function ClientsPage() {
  const router = useRouter();
  const { data: sessionData } = useAuthSession();
  const {
    data: allClients = [],
    error: swrError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<ClientRow[]>("/api/clients", dashboardFetcher);

  // Fail-closed role/permission check aligned with lib/clients/access.ts
  const canManageClients = useMemo(() => {
    if (!sessionData) return false;
    const role = String(sessionData.user?.role || "").toLowerCase();
    return (
      role === "admin" ||
      role === "workspace_owner" ||
      role === "owner" ||
      sessionData.permissions?.["vendors.manage"] === true
    );
  }, [sessionData]);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "Active" | "Inactive">("all");
  const [agreementFilter, setAgreementFilter] = useState<"all" | "active" | "due" | "expired" | "unknown">("all");
  const [quickPill, setQuickPill] = useState<QuickPill>("all");
  const [sortBy, setSortBy] = useState<ClientSort>("renewal");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ClientRow | null>(null);
  const [expandedContactsId, setExpandedContactsId] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);

  const summary = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let due = 0;
    let expired = 0;
    let openJobs = 0;
    for (const c of allClients) {
      if (String(c.status || "Active").toLowerCase() === "inactive") inactive += 1;
      else active += 1;
      if (c.agreement_status === "warning" || c.agreement_status === "critical") due += 1;
      if (c.agreement_status === "expired") expired += 1;
      openJobs += Number(c.open_job_count || 0);
    }
    return { total: allClients.length, active, inactive, due, expired, openJobs };
  }, [allClients]);

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = allClients.filter((c) => {
      if (quickPill === "active" && String(c.status || "Active").toLowerCase() !== "active") return false;
      if (quickPill === "inactive" && String(c.status || "Active").toLowerCase() !== "inactive") return false;
      if (quickPill === "due" && !["warning", "critical"].includes(c.agreement_status || "")) return false;
      if (quickPill === "expired" && c.agreement_status !== "expired") return false;

      if (statusFilter !== "all" && String(c.status || "Active") !== statusFilter) return false;
      if (agreementFilter !== "all") {
        if (agreementFilter === "due") {
          if (!["warning", "critical"].includes(c.agreement_status || "")) return false;
        } else if (agreementFilter === "unknown") {
          if ((c.agreement_status || "unknown") !== "unknown") return false;
        } else if (c.agreement_status !== agreementFilter) {
          return false;
        }
      }

      if (q) {
        const haystacks = [
          c.name,
          c.industry,
          c.service_type,
          c.website,
          c.owner_name,
          ...(c.contacts ?? []).flatMap((sp) => [sp.name, sp.email, sp.phone, sp.designation]),
        ];
        if (!haystacks.some((val) => val && String(val).toLowerCase().includes(q))) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === "renewal") {
      sorted.sort((a, b) => {
        const da = typeof a.agreement_days_left === "number" ? a.agreement_days_left : 999_999;
        const db = typeof b.agreement_days_left === "number" ? b.agreement_days_left : 999_999;
        return da - db || String(a.name || "").localeCompare(String(b.name || ""));
      });
    } else if (sortBy === "jobs") {
      sorted.sort(
        (a, b) =>
          Number(b.open_job_count || 0) - Number(a.open_job_count || 0) ||
          Number(b.application_count || 0) - Number(a.application_count || 0)
      );
    } else if (sortBy === "fees") {
      sorted.sort(
        (a, b) =>
          Number(b.paid_fees_inr || 0) +
          Number(b.pending_fees_inr || 0) -
          (Number(a.paid_fees_inr || 0) + Number(a.pending_fees_inr || 0))
      );
    } else if (sortBy === "name") {
      sorted.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    } else {
      sorted.sort((a, b) => Number(b.id) - Number(a.id));
    }
    return sorted;
  }, [allClients, search, quickPill, statusFilter, agreementFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredClients.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pagedClients = filteredClients.slice(pageStart, pageStart + pageSize);

  const hasActiveFilters =
    Boolean(search.trim()) ||
    statusFilter !== "all" ||
    agreementFilter !== "all" ||
    quickPill !== "all";

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setAgreementFilter("all");
    setQuickPill("all");
    setPage(1);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setToast({ message: `Copied ${label}.`, variant: "success" });
    } catch {
      setToast({ message: "Clipboard permission denied.", variant: "error" });
    }
  }

  function exportCsv() {
    const headers = [
      "ID",
      "Client Name",
      "Status",
      "Industry",
      "Service Type",
      "Website",
      "Owner",
      "Open Jobs",
      "Total Jobs",
      "Applicants",
      "Paid Fees (INR)",
      "Pending Fees (INR)",
      "Agreement Status",
      "Agreement End Date",
      "Days Left",
      "Primary SPOC",
      "Primary SPOC Email",
      "Primary SPOC Phone",
    ];
    const lines = [headers.map((h) => csvSafeCell(h)).join(",")];
    for (const c of filteredClients) {
      const sp = c.contacts?.[0];
      lines.push(
        [
          c.id,
          c.name,
          c.status || "Active",
          c.industry || "",
          c.service_type || "",
          c.website || "",
          c.owner_name || "",
          c.open_job_count ?? 0,
          c.job_count ?? 0,
          c.application_count ?? 0,
          c.paid_fees_inr ?? 0,
          c.pending_fees_inr ?? 0,
          c.agreement_status || "unknown",
          c.agreement_end_date || "",
          c.agreement_days_left ?? "",
          sp?.name || "",
          sp?.email || "",
          sp?.phone || "",
        ]
          .map((cell) => csvSafeCell(cell))
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `clients-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setToast({ message: `Exported ${filteredClients.length} client(s) to CSV.`, variant: "success" });
  }

  async function onDelete(c: ClientRow) {
    if (
      typeof window !== "undefined" &&
      !(await appConfirm(`Delete client "${c.name}"? Clients with open jobs or unpaid fees are protected.`))
    ) {
      return;
    }
    try {
      await apiFetchJson(`/api/clients/${c.id}`, { method: "DELETE" });
      void mutate((prev) => (prev ? prev.filter((x) => x.id !== c.id) : prev), { revalidate: true });
      setToast({ message: `Deleted "${c.name}".`, variant: "success" });
    } catch (e) {
      const msg =
        e instanceof ApiError
          ? e.message
          : (e as Error)?.message || "Delete failed.";
      setToast({ message: msg, variant: "error" });
    }
  }

  const pills: Array<{ key: QuickPill; label: string; count: number; cls: string }> = [
    {
      key: "all",
      label: "All",
      count: summary.total,
      cls: "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
    },
    {
      key: "active",
      label: "Active",
      count: summary.active,
      cls: "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
    },
    {
      key: "due",
      label: "Renewal due",
      count: summary.due,
      cls: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100/70 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200",
    },
    {
      key: "expired",
      label: "Expired",
      count: summary.expired,
      cls: "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100/70 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200",
    },
    {
      key: "inactive",
      label: "Inactive",
      count: summary.inactive,
      cls: "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
    },
  ];

  return (
    <AccessGate permissionKey="vendors.view">
      {toast ? (
        <Toast
          message={toast.message}
          variant={toast.variant}
          onClose={() => setToast(null)}
          autoHideMs={3800}
        />
      ) : null}

      <div className="space-y-4">
        {/* Page Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Clients
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
              {isLoading ? (
                <span>Loading accounts…</span>
              ) : (
                <>
                  <span>
                    <strong className="text-slate-900 dark:text-slate-100">{summary.total}</strong> Total
                  </span>
                  <span>·</span>
                  <span>
                    <strong className="text-emerald-700 dark:text-emerald-400">{summary.active}</strong> Active
                  </span>
                  <span>·</span>
                  <span>
                    <strong className="text-amber-700 dark:text-amber-400">{summary.due}</strong> Renewal due
                  </span>
                  <span>·</span>
                  <span>
                    <strong className="text-[#0f766e] dark:text-teal-400">{summary.openJobs}</strong> Open jobs
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void mutate()}
              disabled={isValidating}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isValidating ? "animate-spin" : ""}`} />
              Refresh
            </button>
            {canManageClients ? (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0d5f59]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add client
              </button>
            ) : null}
          </div>
        </div>

        {/* Single Sticky Toolbar */}
        <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search client, industry, service, SPOC name, email or phone…"
              className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#0f766e] focus:bg-white focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as "all" | "Active" | "Inactive");
              setPage(1);
            }}
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="all">Status: All</option>
            <option value="Active">Status: Active</option>
            <option value="Inactive">Status: Inactive</option>
          </select>

          <select
            aria-label="Filter by agreement"
            value={agreementFilter}
            onChange={(e) => {
              setAgreementFilter(
                e.target.value as "all" | "active" | "due" | "expired" | "unknown"
              );
              setPage(1);
            }}
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="all">Agreement: All</option>
            <option value="active">Active (&gt;notice)</option>
            <option value="due">Renewal due</option>
            <option value="expired">Expired</option>
            <option value="unknown">No dates</option>
          </select>

          <select
            aria-label="Sort clients"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as ClientSort)}
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="renewal">Sort: Renewal soonest</option>
            <option value="recent">Sort: Most recent</option>
            <option value="jobs">Sort: Most open jobs</option>
            <option value="fees">Sort: Highest fees</option>
            <option value="name">Sort: Name A–Z</option>
          </select>

          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredClients.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:text-teal-300 dark:hover:bg-teal-950/50"
            >
              <X className="h-3.5 w-3.5" />
              Clear
            </button>
          ) : null}
        </div>

        {/* Quick Filter Pills */}
        <div className="flex flex-wrap items-center gap-2">
          {pills.map((p) => {
            const active = quickPill === p.key;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  setQuickPill(p.key);
                  setPage(1);
                }}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? "border-[#0d3b38] bg-[#0d3b38] text-white dark:border-teal-500 dark:bg-teal-600"
                    : p.cls
                }`}
              >
                {p.label} ({p.count})
              </button>
            );
          })}
        </div>

        {/* Client Modal */}
        <ClientModal
          open={open}
          mode={editing ? "edit" : "create"}
          initial={editing}
          onClose={() => setOpen(false)}
          onSaved={(saved) => {
            void mutate(
              (prev) => {
                if (!prev) return [saved];
                const idx = prev.findIndex((x) => Number(x.id) === Number(saved.id));
                if (idx === -1) return [saved, ...prev];
                const next = [...prev];
                next[idx] = { ...prev[idx], ...saved };
                return next;
              },
              { revalidate: true }
            );
            setToast({
              message: editing ? `Updated "${saved.name}".` : `Added "${saved.name}".`,
              variant: "success",
            });
          }}
        />

        {/* Table / States */}
        {swrError && allClients.length === 0 ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/80 p-6 text-center shadow-sm dark:border-rose-900 dark:bg-rose-950/40">
            <div className="text-sm font-semibold text-rose-900 dark:text-rose-100">
              Unable to load clients
            </div>
            <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
              {(swrError as Error).message}
            </p>
            <button
              type="button"
              onClick={() => void mutate()}
              className="mt-3 rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
            >
              Retry
            </button>
          </div>
        ) : isLoading ? (
          <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800"
              />
            ))}
          </div>
        ) : filteredClients.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {allClients.length === 0 ? "No clients yet" : "No clients match your filters"}
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {allClients.length === 0
                ? "Click \"Add client\" to create your first account."
                : "Try adjusting your search or quick filter pills."}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59]"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="overflow-x-auto">
              <table className="min-w-[960px] w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                    <th className="px-4 py-3">Client &amp; Industry</th>
                    <th className="px-4 py-3">Primary SPOC</th>
                    <th className="px-4 py-3">Jobs &amp; Pipeline</th>
                    <th className="px-4 py-3">Fees (INR)</th>
                    <th className="px-4 py-3">Agreement</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                  {pagedClients.map((c) => {
                    const contacts: ClientContact[] = Array.isArray(c.contacts) ? c.contacts : [];
                    const primary = contacts[0] || null;
                    const extraCount = Math.max(0, contacts.length - 1);
                    const allEmails = contacts
                      .map((sp) => String(sp.email || "").trim())
                      .filter(Boolean);
                    const isActiveStatus = String(c.status || "Active").toLowerCase() !== "inactive";
                    const editable = canManageClients && c.can_edit !== false;

                    return (
                      <tr
                        key={c.id}
                        className="cursor-pointer transition hover:bg-slate-50/90 dark:hover:bg-slate-800/40"
                        onClick={() => router.push(`/clients/${c.id}`)}
                      >
                        {/* Client & Industry */}
                        <td className="px-4 py-3.5 align-top">
                          <div className="flex items-start gap-2.5">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#e6f4f1] text-[11px] font-bold text-[#0d3b38] dark:bg-teal-950/70 dark:text-teal-300">
                              {initials(c.name)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <Link
                                  href={`/clients/${c.id}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="truncate font-bold text-slate-900 hover:text-[#0f766e] hover:underline dark:text-slate-100 dark:hover:text-teal-300"
                                >
                                  {c.name}
                                </Link>
                                {canManageClients && c.can_edit === false ? (
                                  <span
                                    title={`Read-only · owned by ${c.owner_name || "another recruiter"}`}
                                    className="inline-flex shrink-0 items-center text-slate-400"
                                  >
                                    <Lock className="h-3 w-3" />
                                  </span>
                                ) : null}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                {[c.industry, c.service_type].filter(Boolean).join(" · ") || "—"}
                              </div>
                              {c.owner_name ? (
                                <div className="mt-0.5 text-[10px] text-slate-400 dark:text-slate-500">
                                  Owner: {c.owner_name}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>

                        {/* Primary SPOC */}
                        <td className="px-4 py-3.5 align-top" onClick={(e) => e.stopPropagation()}>
                          {primary ? (
                            <div className="space-y-1">
                              <div className="font-semibold text-slate-800 dark:text-slate-100">
                                {primary.name}
                                {primary.designation ? (
                                  <span className="font-normal text-slate-500 dark:text-slate-400">
                                    {" "}
                                    · {primary.designation}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                                {primary.email ? (
                                  <>
                                    <span className="max-w-[160px] truncate">{primary.email}</span>
                                    <button
                                      type="button"
                                      onClick={() => void copyText(primary.email!, "email")}
                                      className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:bg-slate-800 dark:text-teal-300"
                                      title="Copy email"
                                    >
                                      <Copy className="h-2.5 w-2.5" />
                                      Copy
                                    </button>
                                  </>
                                ) : null}
                                {primary.phone ? (
                                  <a
                                    href={safeTelHref(primary.phone)}
                                    className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:bg-slate-800 dark:text-teal-300"
                                    title={`Call ${primary.phone}`}
                                  >
                                    <Phone className="h-2.5 w-2.5" />
                                    Call
                                  </a>
                                ) : null}
                              </div>
                              {extraCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedContactsId(expandedContactsId === c.id ? null : c.id)
                                  }
                                  className="text-[11px] font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                                >
                                  {expandedContactsId === c.id ? "Hide contacts" : `+${extraCount} more`}
                                </button>
                              ) : null}
                              {expandedContactsId === c.id ? (
                                <div className="mt-1 space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-950">
                                  {contacts.map((sp) => (
                                    <div
                                      key={sp.id ?? `${sp.name}-${sp.email}`}
                                      className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                                    >
                                      <div>
                                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                                          {sp.name}
                                        </span>
                                        {sp.designation ? (
                                          <span className="text-slate-500"> · {sp.designation}</span>
                                        ) : null}
                                        <div className="text-slate-500 dark:text-slate-400">
                                          {[sp.email, sp.phone].filter(Boolean).join(" · ") || "—"}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-1">
                                        {sp.email ? (
                                          <button
                                            type="button"
                                            onClick={() => void copyText(sp.email!, "email")}
                                            className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#0f766e] ring-1 ring-slate-200 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700"
                                          >
                                            Copy
                                          </button>
                                        ) : null}
                                        {sp.phone ? (
                                          <a
                                            href={safeTelHref(sp.phone)}
                                            className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#0f766e] ring-1 ring-slate-200 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700"
                                          >
                                            Call
                                          </a>
                                        ) : null}
                                      </div>
                                    </div>
                                  ))}
                                  {allEmails.length > 1 ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void copyText(allEmails.join(", "), `${allEmails.length} SPOC emails`)
                                      }
                                      className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-[#0f766e] hover:underline dark:text-teal-300"
                                    >
                                      <Copy className="h-2.5 w-2.5" />
                                      Copy all {allEmails.length} emails
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-slate-400">No SPOC added</span>
                          )}
                        </td>

                        {/* Jobs & Pipeline */}
                        <td className="px-4 py-3.5 align-top" onClick={(e) => e.stopPropagation()}>
                          <Link
                            href={`/jobs?client=${encodeURIComponent(c.name)}`}
                            className="font-semibold text-slate-900 hover:text-[#0f766e] hover:underline dark:text-slate-100 dark:hover:text-teal-300"
                          >
                            {Number(c.open_job_count || 0)} Open
                          </Link>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {Number(c.application_count || 0)} Applicants
                            {Number(c.job_count || 0) > Number(c.open_job_count || 0)
                              ? ` · ${Number(c.job_count || 0)} total`
                              : ""}
                          </div>
                        </td>

                        {/* Fees (INR) */}
                        <td className="px-4 py-3.5 align-top whitespace-nowrap">
                          <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatInr(c.paid_fees_inr)} paid
                          </div>
                          <div
                            className={`mt-0.5 text-[11px] ${
                              Number(c.pending_fees_inr || 0) > 0
                                ? "font-medium text-amber-700 dark:text-amber-400"
                                : "text-slate-400 dark:text-slate-500"
                            }`}
                          >
                            {formatInr(c.pending_fees_inr)} pending
                          </div>
                        </td>

                        {/* Agreement */}
                        <td className="px-4 py-3.5 align-top">
                          <AgreementExpiryCell row={c} />
                        </td>

                        {/* Status */}
                        <td className="px-4 py-3.5 align-top">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                              isActiveStatus
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200"
                                : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {isActiveStatus ? "Active" : "Inactive"}
                          </span>
                        </td>

                        {/* Actions */}
                        <td
                          className="px-4 py-3.5 text-right align-top whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1">
                            <Link
                              href={`/clients/${c.id}`}
                              title="View client details"
                              aria-label={`View ${c.name}`}
                              className="rounded-lg p-1.5 text-slate-600 transition hover:bg-[#e6f4f1] hover:text-[#0f766e] dark:text-slate-300 dark:hover:bg-teal-950/50 dark:hover:text-teal-300"
                            >
                              <Eye className="h-4 w-4" />
                            </Link>
                            <Link
                              href={`/jobs?client=${encodeURIComponent(c.name)}`}
                              title="View linked jobs"
                              aria-label={`Jobs for ${c.name}`}
                              className="rounded-lg p-1.5 text-slate-600 transition hover:bg-[#e6f4f1] hover:text-[#0f766e] dark:text-slate-300 dark:hover:bg-teal-950/50 dark:hover:text-teal-300"
                            >
                              <Briefcase className="h-4 w-4" />
                            </Link>
                            {editable ? (
                              <>
                                <button
                                  type="button"
                                  title="Edit client"
                                  aria-label={`Edit ${c.name}`}
                                  onClick={() => {
                                    setEditing(c);
                                    setOpen(true);
                                  }}
                                  className="rounded-lg p-1.5 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  title="Delete client"
                                  aria-label={`Delete ${c.name}`}
                                  onClick={() => void onDelete(c)}
                                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-50 hover:text-rose-700 dark:text-slate-400 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Showing <strong className="text-slate-900 dark:text-slate-100">{pageStart + 1}</strong>–
                  <strong className="text-slate-900 dark:text-slate-100">
                    {Math.min(pageStart + pageSize, filteredClients.length)}
                  </strong>{" "}
                  of <strong className="text-slate-900 dark:text-slate-100">{filteredClients.length}</strong>{" "}
                  clients
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <span className="px-2 font-semibold text-slate-700 dark:text-slate-200">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AccessGate>
  );
}

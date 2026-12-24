"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Files, Loader2, UploadCloud, Wand2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import Toast from "@/components/Toast";

type Job = { id: number; title: string; company?: string | null };

type ParsedRow = {
  row_index: number;
  row_id: string;
  file_name: string;
  parse_ok: boolean;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  linkedin_url: string | null;
  skills: string | null;
  resume_url: string | null;
  confidence: {
    full_name: number;
    email: number;
    phone: number;
    location: number;
    linkedin_url: number;
    skills: number;
    overall: number;
  };
  duplicate_match: {
    by_email: boolean;
    by_phone: boolean;
    existing: Array<{ id: number; full_name: string; email: string | null; phone: string | null }>;
  };
  parse_error?: string;
};

type BulkParseResponse = {
  total: number;
  parsed_ok: number;
  parsed_failed: number;
  rows: ParsedRow[];
};

type BulkImportResponse = {
  total: number;
  imported: number;
  skipped?: number;
  failed: number;
  results: Array<{
    file_name: string;
    ok: boolean;
    skipped?: boolean;
    candidate_id?: number;
    duplicate_candidate_id?: number;
    full_name?: string | null;
    email?: string | null;
    reason?: string;
  }>;
};

function pct(v: number) {
  return `${Math.round(v * 100)}%`;
}

export default function BulkCandidateIntake({ onImported }: { onImported: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [createApplication, setCreateApplication] = useState(false);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState("");
  const [report, setReport] = useState<BulkImportResponse | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "partial" | "error" } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetchJson<Job[]>("/api/jobs")
      .then((j) => {
        if (!cancelled) setJobs(Array.isArray(j) ? j : []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const canParse = useMemo(() => files.length > 0 && !parsing && !importing, [files.length, parsing, importing]);
  const selectedRows = useMemo(() => rows.filter((r) => selected[r.row_id]), [rows, selected]);
  const selectedWithDuplicate = useMemo(
    () => selectedRows.filter((r) => r.duplicate_match.by_email || r.duplicate_match.by_phone),
    [selectedRows]
  );
  const canImport = useMemo(() => {
    if (selectedRows.length <= 0 || parsing || importing) return false;
    if (createApplication && !selectedJobId) return false;
    return true;
  }, [selectedRows.length, parsing, importing, createApplication, selectedJobId]);

  function addFiles(nextList: FileList | null) {
    if (!nextList) return;
    setReport(null);
    setRows([]);
    setSelected({});
    setFiles((prev) => [...prev, ...Array.from(nextList)].slice(0, 50));
  }

  function removeFileAt(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setRows([]);
    setSelected({});
  }

  async function runParse() {
    if (!canParse) return;
    setParsing(true);
    setToast(null);
    setReport(null);
    try {
      const fd = new FormData();
      for (const f of files) fd.append("files", f);
      const res = await apiFetchJson<BulkParseResponse>("/api/candidates/bulk-parse", { method: "POST", body: fd });
      const normalizedRows = res.rows.map((r, i) => ({
        ...r,
        row_index: typeof r.row_index === "number" ? r.row_index : i,
      }));
      setRows(normalizedRows);
      const nextSelected: Record<string, boolean> = {};
      for (const row of normalizedRows) {
        const isDup = row.duplicate_match.by_email || row.duplicate_match.by_phone;
        nextSelected[row.row_id] = row.parse_ok && Boolean(row.email) && Boolean(row.full_name) && !isDup;
      }
      setSelected(nextSelected);
      setToast({
        message: `Parsed ${res.parsed_ok}/${res.total} resumes. Review duplicates & fields before importing.`,
        variant: "success",
      });
    } catch (err: any) {
      setToast({ message: err.message || "Bulk parse failed", variant: "error" });
    } finally {
      setParsing(false);
    }
  }

  function updateRow(rowId: string, patch: Partial<ParsedRow>) {
    setRows((prev) => prev.map((r) => (r.row_id === rowId ? { ...r, ...patch } : r)));
  }

  async function runBulkImport() {
    if (!canImport) return;
    setImporting(true);
    setToast(null);
    setReport(null);
    try {
      // Index files strictly by position in selectedRows so duplicate filenames never collide.
      const manifestRows = selectedRows.map((r, idx) => ({
        row_index: idx,
        file_name: r.file_name,
        full_name: (r.full_name || "").trim() || null,
        email: (r.email || "").trim() || null,
        phone: (r.phone || "").trim() || null,
        location: (r.location || "").trim() || null,
        linkedin_url: (r.linkedin_url || "").trim() || null,
        skills: (r.skills || "").trim() || null,
        resume_url: r.resume_url || null,
      }));
      const fd = new FormData();
      fd.append(
        "manifest",
        JSON.stringify({
          options: {
            create_application: createApplication,
            job_id: createApplication ? Number(selectedJobId) : null,
            update_existing: updateExisting,
          },
          rows: manifestRows,
        })
      );
      for (const r of selectedRows) {
        const file = files[r.row_index];
        if (file) fd.append("files", file);
      }

      const res = await apiFetchJson<BulkImportResponse>("/api/candidates/bulk-import", {
        method: "POST",
        body: fd,
      });
      setReport(res);
      onImported();
      const skipped = Number(res.skipped ?? 0);
      if (res.failed === 0 && skipped === 0) {
        setToast({ message: `Imported ${res.imported} candidate(s).`, variant: "success" });
      } else {
        setToast({
          message: `Imported ${res.imported} · Skipped ${skipped} · Failed ${res.failed}.`,
          variant: res.failed > 0 ? "partial" : "success",
        });
      }
    } catch (err: any) {
      setToast({ message: err.message || "Bulk import failed", variant: "error" });
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="relative space-y-4">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-600">
          Step 1: parse PDF/DOC/DOCX locally (max 50 files, 10 MB each). Step 2: review matches and import.
        </p>
        <label
          htmlFor="bulk-resume-input"
          className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:border-[#0f766e] hover:text-[#0f766e]"
        >
          <UploadCloud className="h-4 w-4" aria-hidden />
          Select files
        </label>
      </div>

      <input
        id="bulk-resume-input"
        type="file"
        multiple
        accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="sr-only"
        onChange={(e) => addFiles(e.target.files)}
        disabled={importing || parsing}
      />

      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-3">
        {files.length === 0 ? (
          <div className="text-xs text-slate-500">No resumes selected yet.</div>
        ) : (
          <>
            <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
              <Files className="h-3.5 w-3.5 text-slate-500" aria-hidden />
              {files.length} file(s) queued
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
              {files.map((f, idx) => (
                <div key={`${idx}-${f.name}-${f.size}`} className="flex items-center justify-between rounded-lg bg-white px-3 py-1.5 text-xs">
                  <span className="truncate pr-3 text-slate-700">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => removeFileAt(idx)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-800"
                    aria-label={`Remove ${f.name}`}
                    disabled={importing || parsing}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runParse()}
          disabled={!canParse}
          className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-4 py-2 text-xs font-semibold text-[#0f766e] hover:bg-teal-100 disabled:opacity-45"
        >
          {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
          {parsing ? "Parsing…" : "Parse resumes"}
        </button>
        <button
          type="button"
          onClick={() => void runBulkImport()}
          disabled={!canImport}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-45"
        >
          {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {importing ? "Importing…" : `Import selected (${selectedRows.length})`}
        </button>
      </div>

      {rows.length > 0 ? (
        <>
          {selectedWithDuplicate.length > 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
                {selectedWithDuplicate.length} selected row(s) match existing candidates
              </div>
              <div className="mt-2 space-y-1">
                {selectedWithDuplicate.map((r) => (
                  <div key={r.row_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5">
                    <span>
                      <strong>{r.file_name}</strong>: matched by{" "}
                      {[r.duplicate_match.by_email && "email", r.duplicate_match.by_phone && "phone"].filter(Boolean).join(" & ")}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {r.duplicate_match.existing.map((ex) => (
                        <Link
                          key={ex.id}
                          href={`/candidates/${ex.id}`}
                          className="font-semibold text-[#0f766e] hover:underline"
                        >
                          Open {ex.full_name} →
                        </Link>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs sm:grid-cols-2">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-800">
              <input
                type="checkbox"
                checked={updateExisting}
                onChange={(e) => setUpdateExisting(e.target.checked)}
                disabled={importing || parsing}
              />
              Update existing matches (fill blank fields only)
            </label>
            <div className="space-y-2">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={createApplication}
                  onChange={(e) => setCreateApplication(e.target.checked)}
                  disabled={importing || parsing}
                />
                Also add to a job (Applied stage)
              </label>
              {createApplication ? (
                <select
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  value={selectedJobId}
                  onChange={(e) => setSelectedJobId(e.target.value)}
                >
                  <option value="">Select job…</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={String(j.id)}>
                      {j.title}{j.company ? ` · ${j.company}` : ""}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
              <span className="text-xs font-semibold text-slate-800">Review parsed rows</span>
              <button
                type="button"
                onClick={() => {
                  const all = rows.every((r) => selected[r.row_id]);
                  const next: Record<string, boolean> = {};
                  for (const r of rows) next[r.row_id] = !all;
                  setSelected(next);
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                Toggle all
              </button>
            </div>
            <div className="max-h-[340px] overflow-auto">
              <table className="w-full min-w-[1060px] text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-2 py-2 text-left">Use</th>
                    <th className="px-2 py-2 text-left">File</th>
                    <th className="px-2 py-2 text-left">Match</th>
                    <th className="px-2 py-2 text-left">Full name</th>
                    <th className="px-2 py-2 text-left">Email</th>
                    <th className="px-2 py-2 text-left">Phone</th>
                    <th className="px-2 py-2 text-left">Location</th>
                    <th className="px-2 py-2 text-left">Skills</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => {
                    const isDup = r.duplicate_match.by_email || r.duplicate_match.by_phone;
                    return (
                      <tr key={r.row_id} className={!r.parse_ok ? "bg-rose-50/40" : isDup ? "bg-amber-50/40" : ""}>
                        <td className="px-2 py-2">
                          <input
                            type="checkbox"
                            checked={Boolean(selected[r.row_id])}
                            disabled={!r.parse_ok}
                            onChange={(e) => setSelected((prev) => ({ ...prev, [r.row_id]: e.target.checked }))}
                          />
                        </td>
                        <td className="max-w-[160px] truncate px-2 py-2 text-slate-700" title={r.file_name}>
                          {r.file_name}
                          {r.parse_error ? <div className="text-[10px] text-rose-600">{r.parse_error}</div> : null}
                        </td>
                        <td className="px-2 py-2">
                          <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                            {pct(r.confidence.overall)}
                          </span>
                          {isDup && r.duplicate_match.existing[0] ? (
                            <Link
                              href={`/candidates/${r.duplicate_match.existing[0].id}`}
                              className="mt-0.5 block text-[10px] font-semibold text-amber-800 hover:underline"
                            >
                              Duplicate →
                            </Link>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <input value={r.full_name || ""} onChange={(e) => updateRow(r.row_id, { full_name: e.target.value })} className="w-36 rounded border border-slate-200 px-2 py-1" />
                        </td>
                        <td className="px-2 py-2">
                          <input value={r.email || ""} onChange={(e) => updateRow(r.row_id, { email: e.target.value })} className="w-48 rounded border border-slate-200 px-2 py-1" />
                        </td>
                        <td className="px-2 py-2">
                          <input value={r.phone || ""} onChange={(e) => updateRow(r.row_id, { phone: e.target.value })} className="w-32 rounded border border-slate-200 px-2 py-1" />
                        </td>
                        <td className="px-2 py-2">
                          <input value={r.location || ""} onChange={(e) => updateRow(r.row_id, { location: e.target.value })} className="w-32 rounded border border-slate-200 px-2 py-1" />
                        </td>
                        <td className="px-2 py-2">
                          <input value={r.skills || ""} onChange={(e) => updateRow(r.row_id, { skills: e.target.value })} className="w-56 rounded border border-slate-200 px-2 py-1" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}

      {report ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
          <div className="font-semibold text-slate-900">
            Import summary: {report.imported} imported · {Number(report.skipped ?? 0)} skipped · {report.failed} failed
          </div>
          <div className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-1">
            {report.results.map((r, idx) => (
              <div key={`${r.file_name}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-1.5">
                <span className={r.ok ? "text-emerald-700" : r.skipped ? "text-amber-800" : "text-rose-700"}>
                  {r.file_name} → {r.ok ? `${r.full_name || "Candidate"} (${r.email || ""})` : r.reason || "Failed"}
                </span>
                {(r.duplicate_candidate_id || r.candidate_id) ? (
                  <Link href={`/candidates/${r.duplicate_candidate_id ?? r.candidate_id}`} className="font-semibold text-[#0f766e] hover:underline">
                    Open profile →
                  </Link>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

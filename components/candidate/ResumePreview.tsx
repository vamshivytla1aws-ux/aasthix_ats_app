"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, FileText, FileUp } from "lucide-react";
import { normalizeResumeLink } from "@/lib/resumeLink";
import { extractResumeFileName } from "@/components/candidate/profileTypes";

export default function ResumePreview({
  resumeUrl,
  fileName,
  canReplace = false,
  uploading = false,
  onReplace,
  uploadMessage,
  uploadError,
}: {
  resumeUrl: string | null;
  fileName?: string;
  canReplace?: boolean;
  uploading?: boolean;
  onReplace?: (file: File | null) => void | Promise<void>;
  uploadMessage?: string | null;
  uploadError?: string | null;
}) {
  const previewUrl = useMemo(() => normalizeResumeLink(resumeUrl), [resumeUrl]);
  const downloadHref = useMemo(() => normalizeResumeLink(resumeUrl) || resumeUrl || null, [resumeUrl]);
  const displayName = useMemo(() => fileName || extractResumeFileName(resumeUrl), [fileName, resumeUrl]);
  const isWordDoc = useMemo(() => /\.(doc|docx)$/i.test(displayName), [displayName]);
  const isPdf = useMemo(() => /\.pdf$/i.test(displayName), [displayName]);

  const [loading, setLoading] = useState(Boolean(previewUrl) && !isWordDoc);
  const [previewFailed, setPreviewFailed] = useState(isWordDoc);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLoading(Boolean(previewUrl) && !isWordDoc);
    setPreviewFailed(isWordDoc);
  }, [previewUrl, isWordDoc]);

  useEffect(() => {
    if (!previewUrl || !loading || isWordDoc) return;
    const t = window.setTimeout(() => {
      setLoading(false);
      setPreviewFailed(true);
    }, 12000);
    return () => window.clearTimeout(t);
  }, [previewUrl, loading, isWordDoc]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-[#0f766e]" aria-hidden />
          <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            {previewUrl ? `Resume Preview — ${displayName}` : "Resume Preview"}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canReplace && onReplace ? (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden />
                {uploading ? "Uploading…" : previewUrl ? "Replace resume" : "Upload resume"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  void onReplace(file);
                  e.target.value = "";
                }}
                disabled={uploading}
              />
            </>
          ) : null}

          {downloadHref ? (
            <a
              href={downloadHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              {isPdf ? "Download PDF" : "Download Resume"}
            </a>
          ) : null}
        </div>
      </div>

      {uploadMessage ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-300">
          {uploadMessage}
        </div>
      ) : null}
      {uploadError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300" role="alert">
          {uploadError}
        </div>
      ) : null}

      {resumeUrl && previewUrl ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950/40">
          {loading && !previewFailed ? (
            <div className="flex h-[520px] w-full items-center justify-center p-4 text-sm text-slate-500 animate-pulse dark:text-slate-400">
              Loading resume preview…
            </div>
          ) : null}
          {!previewFailed ? (
            <iframe
              src={previewUrl}
              className={["h-[520px] w-full bg-white", loading ? "hidden" : "block"].join(" ")}
              title={`Resume preview for ${displayName}`}
              onLoad={() => setLoading(false)}
              onError={() => {
                setLoading(false);
                setPreviewFailed(true);
              }}
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <FileText className="h-9 w-9 text-slate-400" aria-hidden />
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {isWordDoc
                    ? "Inline preview isn't available for Word documents."
                    : "Preview couldn't be rendered inline for this file."}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Download or open the resume in a new tab to inspect the full document.
                </p>
              </div>
              {downloadHref ? (
                <a
                  href={downloadHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  Open resume
                </a>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-12 text-center dark:border-slate-700 dark:bg-slate-950/30">
          <FileText className="h-8 w-8 text-slate-400" aria-hidden />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No resume uploaded</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Upload a PDF, DOC, or DOCX resume (up to 10 MB) to preview it here.
          </p>
        </div>
      )}
    </div>
  );
}

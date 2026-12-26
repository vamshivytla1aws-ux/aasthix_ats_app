"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Copy, ExternalLink, Instagram, Linkedin, RefreshCw, Share2, X as CloseIcon } from "lucide-react";

type JobForShare = {
  id: number;
  title: string;
  location?: string | null;
  employment_type?: string | null;
  experience_requirement?: string | null;
  status?: string | null;
  open_positions?: number | null;
};

type ShareResponse = {
  configured: boolean;
  public_path: string;
  public_url: string;
  job: JobForShare;
};

type LinkedInDraftResponse = {
  platform: "linkedin";
  share_url: string;
  post_text: string;
  job_summary?: {
    title?: string | null;
    location?: string | null;
    employment_type?: string | null;
    experience_requirement?: string | null;
  };
  error?: string;
};

type CachedLinkedInDraft = {
  shareUrl: string;
  draft: string;
  updatedAt: string;
};

function clean(value: string | null | undefined) {
  return String(value || "").trim();
}

function buildCaption(job: JobForShare, shareUrl: string) {
  const details = [clean(job.location), clean(job.employment_type), clean(job.experience_requirement)].filter(Boolean);
  const lines = [`We're hiring: ${job.title}`];
  if (details.length > 0) lines.push(details.join(" | "));
  lines.push("Apply here:");
  lines.push(shareUrl);
  return lines.join("\n");
}

function buildShortCaption(job: JobForShare, shareUrl: string) {
  const detail = clean(job.location) || clean(job.experience_requirement) || clean(job.employment_type);
  return [`We're hiring for ${job.title}.`, detail, shareUrl].filter(Boolean).join(" ");
}

function linkedinDraftStorageKey(jobId: number) {
  return `ats-linkedin-draft:${jobId}`;
}

function readCachedLinkedInDraft(jobId: number): CachedLinkedInDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(linkedinDraftStorageKey(jobId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedLinkedInDraft>;
    if (typeof parsed?.draft !== "string" || !parsed.draft.trim()) return null;
    if (typeof parsed?.shareUrl !== "string" || !parsed.shareUrl.trim()) return null;
    return {
      draft: parsed.draft.trim(),
      shareUrl: parsed.shareUrl.trim(),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

function writeCachedLinkedInDraft(jobId: number, draft: string, shareUrl: string) {
  if (typeof window === "undefined") return;
  try {
    const payload: CachedLinkedInDraft = {
      draft: draft.trim(),
      shareUrl: shareUrl.trim(),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(linkedinDraftStorageKey(jobId), JSON.stringify(payload));
  } catch {
    // ignore storage failures
  }
}

export default function SocialShareModal({
  open,
  job,
  onClose,
  onToast,
}: {
  open: boolean;
  job: JobForShare;
  onClose: () => void;
  onToast: (message: string, variant?: "success" | "error") => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<ShareResponse | null>(null);
  const [linkedinDraft, setLinkedinDraft] = useState("");
  const [linkedinDraftLoading, setLinkedinDraftLoading] = useState(false);
  const [linkedinDraftError, setLinkedinDraftError] = useState<string | null>(null);
  const [trackedDraftEdit, setTrackedDraftEdit] = useState(false);

  const track = useCallback(async (eventType: string) => {
    try {
      await fetch("/api/careers/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_type: eventType,
          job_id: job.id,
          session_id: `ats-share-${job.id}`,
          meta: { source: "ats_job_detail" },
        }),
      });
    } catch {
      // ignore
    }
  }, [job.id]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPayload(null);
    setLinkedinDraft("");
    setLinkedinDraftError(null);
    setTrackedDraftEdit(false);

    void track("share_modal_open");
    void (async () => {
      try {
        const res = await fetch(`/api/careers/job/${job.id}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as Partial<ShareResponse> & { error?: string };
        if (cancelled) return;
        if (!res.ok || !data.public_url || !data.public_path || !data.job) {
          setError(typeof data.error === "string" ? data.error : "This job is not available for public sharing.");
          setLoading(false);
          return;
        }
        setPayload(data as ShareResponse);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError("We couldn't prepare the public share link right now.");
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [job.id, open, track]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const shareUrl = payload?.public_url || "";
  const longCaption = useMemo(() => buildCaption(job, shareUrl), [job, shareUrl]);
  const shortCaption = useMemo(() => buildShortCaption(job, shareUrl), [job, shareUrl]);
  const linkedinUrl = useMemo(
    () => `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`,
    [shareUrl]
  );
  const xUrl = useMemo(
    () => `https://twitter.com/intent/tweet?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shortCaption)}`,
    [shareUrl, shortCaption]
  );

  const [regenTick, setRegenTick] = useState(0);

  useEffect(() => {
    if (!open || !shareUrl) return;
    let cancelled = false;
    setLinkedinDraftError(null);
    if (regenTick === 0) {
      const cached = readCachedLinkedInDraft(job.id);
      if (cached && cached.shareUrl === shareUrl) {
        setLinkedinDraft(cached.draft);
        setLinkedinDraftLoading(false);
        return () => {
          cancelled = true;
        };
      }
    }

    setLinkedinDraftLoading(true);
    void track("linkedin_ai_draft_requested");

    void (async () => {
      try {
        const res = await fetch(`/api/jobs/${job.id}/social-draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform: "linkedin" }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<LinkedInDraftResponse> & { error?: string };
        if (cancelled) return;
        if (!res.ok || typeof data.post_text !== "string" || !data.post_text.trim()) {
          setLinkedinDraftError(typeof data.error === "string" ? data.error : "We couldn't generate the LinkedIn draft.");
          setLinkedinDraftLoading(false);
          void track("linkedin_ai_draft_failed");
          return;
        }
        const nextDraft = data.post_text.trim();
        setLinkedinDraft(nextDraft);
        writeCachedLinkedInDraft(job.id, nextDraft, shareUrl);
        setLinkedinDraftLoading(false);
        void track("linkedin_ai_draft_generated");
      } catch {
        if (!cancelled) {
          setLinkedinDraftError("We couldn't generate the LinkedIn draft.");
          setLinkedinDraftLoading(false);
          void track("linkedin_ai_draft_failed");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [job.id, open, shareUrl, track, regenTick]);

  async function copyText(text: string, successMessage: string, eventType: string) {
    try {
      await navigator.clipboard.writeText(text);
      onToast(successMessage, "success");
      void track(eventType);
    } catch {
      onToast("Clipboard copy failed. Please copy it manually.", "error");
    }
  }

  async function handleLinkedInShare() {
    if (!shareUrl || loading) return;
    if (!linkedinDraft && linkedinDraftLoading) return;

    if (linkedinDraft.trim()) {
      try {
        await navigator.clipboard.writeText(linkedinDraft.trim());
        onToast("LinkedIn draft copied. Paste it into LinkedIn after the share page opens.", "success");
        void track("linkedin_ai_copy_and_share");
      } catch {
        onToast("LinkedIn page will open, but clipboard copy failed.", "error");
      }
    } else {
      onToast("Opening LinkedIn share page. Copy the preview text manually if needed.", "success");
      void track("share_linkedin_click");
    }

    window.open(linkedinUrl, "_blank", "noopener,noreferrer");
  }

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex items-start justify-center overflow-y-auto p-2 sm:p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Post in social media">
      <button type="button" className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={onClose} aria-label="Close" />
      <div className="relative z-10 my-2 max-h-[calc(100vh-1rem)] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-950 sm:my-4 sm:max-h-[calc(100vh-2rem)] sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-950">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.16em] text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300">
              <Share2 className="h-3.5 w-3.5" />
              Social sharing
            </div>
            <h2 className="mt-3 text-xl font-semibold text-slate-900 dark:text-slate-100">Post in social media</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Share a stable public JD link without exposing the company name on the public page.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-900"
            aria-label="Close social sharing"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-4 px-4 py-4 sm:gap-6 sm:px-6 sm:py-6 lg:grid-cols-[1.1fr_0.9fr]">
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/70">
              <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">Preview</div>
              <h3 className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">{job.title}</h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                {[clean(job.location), clean(job.employment_type), clean(job.experience_requirement)].filter(Boolean).join(" • ") || "Public single-job careers page"}
              </p>
              <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-white px-3 py-2 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
                {loading ? "Preparing share link..." : shareUrl || "Public link unavailable"}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">LinkedIn preview</div>
                <button
                  type="button"
                  disabled={!shareUrl || linkedinDraftLoading}
                  onClick={() => {
                    try {
                      window.localStorage.removeItem(`ats-linkedin-draft:${job.id}`);
                    } catch {
                      /* ignore */
                    }
                    setLinkedinDraft("");
                    setRegenTick((t) => t + 1);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <RefreshCw className={["h-3 w-3", linkedinDraftLoading ? "animate-spin" : ""].join(" ")} aria-hidden />
                  Regenerate
                </button>
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">
                We&apos;ll generate a LinkedIn-ready draft with the mandatory hashtag <span className="font-semibold text-slate-700 dark:text-slate-200">#AASTHIXTALENT</span>, JD-based hashtags, and the careers link footer. You can edit it before sharing.
              </p>
              <textarea
                value={linkedinDraft}
                onChange={(event) => {
                  const nextDraft = event.target.value;
                  setLinkedinDraft(nextDraft);
                  if (shareUrl.trim()) {
                    writeCachedLinkedInDraft(job.id, nextDraft, shareUrl);
                  }
                  if (!trackedDraftEdit) {
                    setTrackedDraftEdit(true);
                    void track("linkedin_ai_preview_edited");
                  }
                }}
                placeholder={linkedinDraftLoading ? "Generating LinkedIn preview..." : "LinkedIn preview will appear here."}
                disabled={linkedinDraftLoading}
                className="mt-3 min-h-[220px] w-full rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-700 outline-none transition focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100 disabled:cursor-wait disabled:opacity-80 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-200 dark:focus:border-indigo-700 dark:focus:ring-indigo-900/40"
              />
              {linkedinDraftError ? (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                  {linkedinDraftError}
                </div>
              ) : null}
              <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
                LinkedIn will open with the careers link card as before. LinkedIn does not auto-fill website-shared post text, so we&apos;ll copy the reviewed text for you to paste into the LinkedIn composer before clicking Post.
              </div>
              <div className="mt-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400">
                Manual fallback text:
                <pre className="mt-2 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{longCaption}</pre>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {error ? (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
                {error}
              </div>
            ) : null}

            <button
              type="button"
              disabled={!shareUrl || loading}
              onClick={() => void copyText(shareUrl, "Public share link copied.", "copy_public_link")}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-left text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-900"
            >
              <span>Copy link</span>
              <Copy className="h-4 w-4" />
            </button>

            <Link
              href={shareUrl || "#"}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                if (shareUrl) void track("open_public_page");
              }}
              className={`flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-sm font-medium transition dark:border-slate-800 ${
                shareUrl ? "text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-900" : "pointer-events-none opacity-60"
              }`}
            >
              <span>Open public page</span>
              <ExternalLink className="h-4 w-4" />
            </Link>

            <button
              type="button"
              disabled={!linkedinDraft.trim() || linkedinDraftLoading}
              onClick={() => void copyText(linkedinDraft.trim(), "LinkedIn preview copied.", "linkedin_ai_copy_and_share")}
              className="flex w-full items-center justify-between rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-left text-sm font-medium text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-900/50 dark:bg-indigo-950/30 dark:text-indigo-200 dark:hover:bg-indigo-950/50"
            >
              <span>Copy LinkedIn preview</span>
              <Copy className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={!shareUrl || loading || linkedinDraftLoading}
              onClick={() => void handleLinkedInShare()}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-left text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-900"
            >
              <span>Copy + open LinkedIn</span>
              <Linkedin className="h-4 w-4" />
            </button>

            <Link
              href={shareUrl ? xUrl : "#"}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                if (shareUrl) void track("share_x_click");
              }}
              className={`flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-sm font-medium transition dark:border-slate-800 ${
                shareUrl ? "text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-900" : "pointer-events-none opacity-60"
              }`}
            >
              <span>Share to X</span>
              <span className="text-sm font-semibold">X</span>
            </Link>

            <button
              type="button"
              disabled={!shareUrl || loading}
              onClick={() => void copyText(longCaption, "Ready-to-post caption copied.", "copy_instagram_caption")}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-left text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-900"
            >
              <span>Copy Instagram / ready-to-post caption</span>
              <Instagram className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={!shareUrl || loading}
              onClick={() => void copyText(shortCaption, "Short social caption copied.", "copy_short_caption")}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 text-left text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-900"
            >
              <span>Copy short social caption</span>
              <Copy className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

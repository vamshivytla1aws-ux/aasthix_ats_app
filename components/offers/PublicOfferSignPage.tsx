"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { FileSignature, AlertCircle, XCircle, ShieldCheck } from "lucide-react";
import { formatOfferCurrency, formatOfferDate } from "@/lib/offers/templates";
import { ATS_EASE, ATS_SPRING } from "@/components/ui/MotionPrimitives";

type PublicOfferData = {
  offer_ref: string;
  offer_kind?: "employment" | "internship";
  duration_months?: number | null;
  end_date?: string | null;
  monthly_stipend?: string | number | null;
  status: string;
  company_name: string;
  candidate_name: string;
  designation: string;
  department: string | null;
  work_location: string | null;
  employment_type: string;
  currency: string;
  ctc_annual: string | number;
  fixed_pay: string | number | null;
  variable_pay: string | number | null;
  joining_bonus: string | number | null;
  joining_date: string | null;
  expiry_date: string | null;
  rendered_subject: string | null;
  rendered_body: string | null;
  signatory_name: string | null;
  signatory_title: string | null;
  signed_by_name: string | null;
  signed_at: string | null;
  declined_reason: string | null;
  pdf_sha256: string | null;
};

export default function PublicOfferSignPage({ token }: { token: string }) {
  const [offer, setOffer] = useState<PublicOfferData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signedName, setSignedName] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/public/offers/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Unable to load offer.");
        if (active) {
          setOffer(data as PublicOfferData);
          setSignedName(String((data as PublicOfferData).candidate_name || ""));
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Unable to load offer.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function handleSign(e: React.FormEvent) {
    e.preventDefault();
    if (!acceptTerms || !signedName.trim()) {
      setActionError("Please enter your full name and accept the offer terms.");
      return;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/public/offers/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign", signed_name: signedName.trim(), accept_terms: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to sign offer.");
      setOffer((prev) =>
        prev
          ? { ...prev, status: "signed", signed_by_name: data.signed_by_name, signed_at: data.signed_at }
          : prev
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to sign offer.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecline() {
    setSubmitting(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/public/offers/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decline", reason: declineReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to decline offer.");
      setOffer((prev) => (prev ? { ...prev, status: "declined", declined_reason: declineReason.trim() || null } : prev));
      setDeclineOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to decline offer.");
    } finally {
      setSubmitting(false);
    }
  }

  const reducedMotion = useReducedMotion();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 px-4 py-10 text-slate-300">
        <div className="mx-auto max-w-3xl space-y-6">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
            <div className="h-3 w-32 animate-pulse rounded bg-slate-800" />
            <div className="mt-3 h-7 w-64 animate-pulse rounded-lg bg-slate-800" />
            <div className="mt-2 h-3 w-48 animate-pulse rounded bg-slate-800/80" />
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl border border-slate-800 bg-slate-950/60" />
              ))}
            </div>
          </div>
          <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-6 sm:p-8">
            {[95, 88, 92, 70, 96, 84, 62].map((w, i) => (
              <div key={i} className="h-3.5 animate-pulse rounded bg-slate-800/80" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !offer) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
        <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center text-slate-200">
          <AlertCircle className="mx-auto h-10 w-10 text-rose-400" aria-hidden />
          <h1 className="mt-4 text-lg font-semibold">Offer Link Unavailable</h1>
          <p className="mt-2 text-sm text-slate-400">{error || "This offer link is invalid or has expired."}</p>
        </div>
      </div>
    );
  }

  const canRespond = ["sent", "viewed"].includes(offer.status);
  const isInternship = offer.offer_kind === "internship";
  const stipendNum = Number(offer.monthly_stipend || 0);
  const durationMonths = Number(offer.duration_months || 6);

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-teal-400">
                {offer.company_name}{isInternship ? " · Internship Offer Letter" : ""}
              </p>
              <h1 className="mt-1 text-2xl font-bold text-white">{offer.designation}</h1>
              <p className="mt-1 text-xs text-slate-400">
                Reference: <span className="font-mono text-slate-200">{offer.offer_ref}</span> · Prepared for {offer.candidate_name}
              </p>
            </div>
            <span className="rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-semibold capitalize text-teal-300">
              {offer.status.replace(/_/g, " ")}
            </span>
          </div>

          {isInternship ? (
            <div className="mt-5 grid gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Stipend</div>
                <div className="mt-1 text-sm font-bold text-white">
                  {stipendNum > 0 ? `${formatOfferCurrency(stipendNum, offer.currency)} / mo` : "Unpaid"}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Duration</div>
                <div className="mt-1 text-sm font-semibold text-white">
                  {durationMonths} {durationMonths === 1 ? "Month" : "Months"}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Start Date</div>
                <div className="mt-1 text-sm font-semibold text-white">{formatOfferDate(offer.joining_date)}</div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">End Date</div>
                <div className="mt-1 text-sm font-semibold text-white">{formatOfferDate(offer.end_date)}</div>
              </div>
            </div>
          ) : (
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Annual CTC</div>
                <div className="mt-1 text-base font-bold text-white">{formatOfferCurrency(offer.ctc_annual, offer.currency)}</div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Joining Date</div>
                <div className="mt-1 text-sm font-semibold text-white">{formatOfferDate(offer.joining_date)}</div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Valid Until</div>
                <div className="mt-1 text-sm font-semibold text-white">{formatOfferDate(offer.expiry_date)}</div>
              </div>
            </div>
          )}
        </header>

        <article className="rounded-2xl border border-slate-800 bg-slate-900 p-6 sm:p-8">
          <div className="whitespace-pre-wrap text-sm leading-7 text-slate-200">{offer.rendered_body}</div>
          {offer.pdf_sha256 ? (
            <div className="mt-6 flex items-center gap-2 border-t border-slate-800 pt-4 font-mono text-[10px] text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-teal-500" aria-hidden />
              Document Integrity SHA-256: {offer.pdf_sha256}
            </div>
          ) : null}
        </article>

        <AnimatePresence mode="wait">
        {offer.status === "signed" ? (
          <motion.div
            key="signed"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={ATS_SPRING}
            className="relative overflow-hidden rounded-2xl border border-teal-500/50 bg-teal-950/50 p-6 text-teal-100 shadow-lg"
          >
            {!reducedMotion ? (
              <div className="pointer-events-none absolute inset-0" aria-hidden>
                {[
                  { x: -110, y: -42, c: "bg-teal-400" },
                  { x: -65, y: -64, c: "bg-emerald-300" },
                  { x: -18, y: -72, c: "bg-amber-300" },
                  { x: 32, y: -66, c: "bg-teal-300" },
                  { x: 84, y: -56, c: "bg-sky-300" },
                  { x: 122, y: -36, c: "bg-emerald-400" },
                ].map((p, idx) => (
                  <motion.span
                    key={idx}
                    className={`absolute left-12 top-12 h-2 w-2 rounded-full ${p.c}`}
                    initial={{ opacity: 0, x: 0, y: 0, scale: 0.3 }}
                    animate={{ opacity: [0, 1, 0], x: p.x, y: p.y, scale: [0.4, 1.15, 0.2] }}
                    transition={{ duration: 0.95, delay: 0.1 + idx * 0.04, ease: ATS_EASE }}
                  />
                ))}
              </div>
            ) : null}
            <div className="relative flex items-start gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-teal-500/20 ring-1 ring-teal-400/50">
                <svg viewBox="0 0 24 24" className="h-6 w-6 text-teal-300" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <motion.path
                    d="M5 13l4 4L19 7"
                    initial={{ pathLength: reducedMotion ? 1 : 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.45, delay: 0.1, ease: ATS_EASE }}
                  />
                </svg>
              </div>
              <div>
                <div className="text-base font-semibold text-white">
                  Offer Accepted &amp; Electronically Signed
                </div>
                <p className="mt-1.5 text-sm text-teal-100/90">
                  Signed by <strong>{offer.signed_by_name}</strong> on {formatOfferDate(offer.signed_at)}. Welcome to {offer.company_name}!
                </p>
              </div>
            </div>
          </motion.div>
        ) : offer.status === "declined" ? (
          <motion.div
            key="declined"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: ATS_EASE }}
            className="rounded-2xl border border-rose-800/60 bg-rose-950/30 p-6 text-rose-200"
          >
            <div className="flex items-center gap-2 font-semibold">
              <XCircle className="h-5 w-5 text-rose-400" aria-hidden />
              Offer Declined
            </div>
            {offer.declined_reason ? <p className="mt-1 text-sm">{offer.declined_reason}</p> : null}
          </motion.div>
        ) : canRespond ? (
          <motion.section
            key="respond"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: ATS_EASE }}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6"
          >
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <FileSignature className="h-5 w-5 text-teal-400" aria-hidden />
              Accept & Electronically Sign
            </h2>
            {actionError ? (
              <p className="mt-3 rounded-lg border border-rose-700 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">{actionError}</p>
            ) : null}
            <form onSubmit={handleSign} className="mt-4 space-y-4">
              <label className="block text-xs font-medium text-slate-300">
                Type your full legal name as your electronic signature
                <input
                  required
                  value={signedName}
                  onChange={(e) => setSignedName(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-teal-500"
                />
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={acceptTerms}
                  onChange={(e) => setAcceptTerms(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600"
                />
                <span>
                  I agree to the terms of this offer letter and understand that typing my name above constitutes my legally binding electronic signature.
                </span>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setDeclineOpen((v) => !v)}
                  className="rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Decline Offer
                </button>
                <button
                  type="submit"
                  disabled={submitting || !acceptTerms}
                  className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50"
                >
                  <FileSignature className="h-4 w-4" aria-hidden />
                  {submitting ? "Signing..." : isInternship ? "Sign & Accept Internship" : "Sign & Accept Offer"}
                </button>
              </div>
            </form>

            <AnimatePresence initial={false}>
              {declineOpen ? (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: ATS_EASE }}
                  className="mt-4 space-y-2 border-t border-slate-800 pt-4"
                >
                  <textarea
                    rows={2}
                    placeholder="Optional reason for declining"
                    value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDecline()}
                    className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    Confirm Decline
                  </button>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </motion.section>
        ) : (
          <motion.div
            key="closed"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400"
          >
            This offer is currently <strong>{offer.status}</strong> and no longer accepting responses.
          </motion.div>
        )}
        </AnimatePresence>
      </div>
    </div>
  );
}

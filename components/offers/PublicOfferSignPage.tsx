"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, FileSignature, AlertCircle, XCircle, ShieldCheck } from "lucide-react";
import { formatOfferCurrency, formatOfferDate } from "@/lib/offers/templates";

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

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        Loading your offer letter...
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

        {offer.status === "signed" ? (
          <div className="rounded-2xl border border-teal-700/60 bg-teal-950/40 p-6 text-teal-100">
            <div className="flex items-center gap-2 text-base font-semibold">
              <CheckCircle2 className="h-5 w-5 text-teal-400" aria-hidden />
              Offer Accepted & Electronically Signed
            </div>
            <p className="mt-2 text-sm text-teal-200/90">
              Signed by <strong>{offer.signed_by_name}</strong> on {formatOfferDate(offer.signed_at)}. Welcome to {offer.company_name}!
            </p>
          </div>
        ) : offer.status === "declined" ? (
          <div className="rounded-2xl border border-rose-800/60 bg-rose-950/30 p-6 text-rose-200">
            <div className="flex items-center gap-2 font-semibold">
              <XCircle className="h-5 w-5 text-rose-400" aria-hidden />
              Offer Declined
            </div>
            {offer.declined_reason ? <p className="mt-1 text-sm">{offer.declined_reason}</p> : null}
          </div>
        ) : canRespond ? (
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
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

            {declineOpen ? (
              <div className="mt-4 space-y-2 border-t border-slate-800 pt-4">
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
              </div>
            ) : null}
          </section>
        ) : (
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400">
            This offer is currently <strong>{offer.status}</strong> and no longer accepting responses.
          </div>
        )}
      </div>
    </div>
  );
}

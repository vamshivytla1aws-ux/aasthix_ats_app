"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import BrandLogo from "@/components/BrandLogo";
import { apiFetchJson } from "@/lib/apiClient";

const DEVICE_KEY = "ats-screening-device-id";

function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") return "";
  try {
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id || id.length < 8) {
      id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return `fallback-${Date.now()}`;
  }
}

function localDraftKey(testId: number) {
  return `ats-screening-local-draft-${testId}`;
}

type PublicTest = {
  id: number;
  status: "pending" | "submitted" | "expired";
  expires_at: string;
  submitted_at: string | null;
  score: number | null;
  feedback: string | null;
  strengths: string | null;
  weaknesses: string | null;
  quality_flag: "high-quality" | "average" | "weak" | null;
  candidate_name: string;
  job_title: string;
};

type PublicQuestion = {
  id: number;
  question_type: string;
  question_text: string;
  sort_order: number;
  answer_text: string;
};

export default function ScreeningTestPage() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const testId = Number(params?.id);
  const token = String(search.get("token") || "");

  const [deviceId, setDeviceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "local">("idle");
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<PublicTest | null>(null);
  const [questions, setQuestions] = useState<PublicQuestion[]>([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);

  const load = useCallback(async () => {
    if (!Number.isInteger(testId) || testId <= 0 || !token) {
      setError("Invalid test link.");
      setLoading(false);
      return;
    }
    const dev = deviceId || getOrCreateDeviceId();
    if (!deviceId) setDeviceId(dev);

    setLoading(true);
    setError(null);
    try {
      const data = await apiFetchJson<{ test: PublicTest; questions: PublicQuestion[] }>(
        `/api/screening-tests/${testId}/public?token=${encodeURIComponent(token)}&device_id=${encodeURIComponent(dev)}`,
      );
      setTest(data.test);
      let qs = data.questions || [];
      try {
        const raw = window.localStorage.getItem(localDraftKey(testId));
        if (raw && data.test?.status === "pending") {
          const parsed = JSON.parse(raw) as Record<string, string>;
          qs = qs.map((q) => ({
            ...q,
            answer_text: q.answer_text || parsed[String(q.id)] || "",
          }));
        }
      } catch {
        // ignore storage errors
      }
      setQuestions(qs);
      dirtyRef.current = false;
      setSaveStatus("idle");
    } catch (err: unknown) {
      setTest(null);
      setQuestions([]);
      setError(err instanceof Error ? err.message : "Failed to load screening test");
    } finally {
      setLoading(false);
    }
  }, [testId, token, deviceId]);

  useEffect(() => {
    setDeviceId(getOrCreateDeviceId());
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    void load();
  }, [load, deviceId]);

  useEffect(() => {
    if (test?.status !== "pending") return;
    const t = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [test?.status]);

  const remainingMs = useMemo(() => {
    if (!test?.expires_at) return 0;
    return Math.max(0, new Date(test.expires_at).getTime() - nowTick);
  }, [test?.expires_at, nowTick]);

  const remainingText = useMemo(() => {
    const totalMins = Math.ceil(remainingMs / 60_000);
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return `${hours}h ${mins}m`;
  }, [remainingMs]);

  const warn30 = test?.status === "pending" && remainingMs > 0 && remainingMs <= 30 * 60 * 1000;
  const warn5 = test?.status === "pending" && remainingMs > 0 && remainingMs <= 5 * 60 * 1000;

  function persistLocalDraft(qs: PublicQuestion[]) {
    try {
      const map: Record<string, string> = {};
      for (const q of qs) map[String(q.id)] = q.answer_text;
      window.localStorage.setItem(localDraftKey(testId), JSON.stringify(map));
    } catch {
      // ignore storage errors
    }
  }

  function setAnswer(questionId: number, value: string) {
    dirtyRef.current = true;
    setQuestions((prev) => {
      const next = prev.map((q) => (q.id === questionId ? { ...q, answer_text: value } : q));
      persistLocalDraft(next);
      return next;
    });
  }

  useEffect(() => {
    if (test?.status !== "pending" || !deviceId || !token || !dirtyRef.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setSaveStatus("saving");
    saveTimer.current = setTimeout(async () => {
      try {
        const answers: Record<string, string> = {};
        for (const q of questions) answers[String(q.id)] = q.answer_text;
        await apiFetchJson(`/api/screening-tests/${testId}/draft`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, device_id: deviceId, answers }),
        });
        setSaveStatus("saved");
      } catch {
        setSaveStatus("local");
      }
    }, 900);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [questions, test?.status, testId, token, deviceId]);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (test?.status !== "pending" || !dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [test?.status]);

  async function submit() {
    if (!test || test.status !== "pending" || submitting) return;
    if (remainingMs <= 0) {
      setError("This test link has expired. Please contact your recruiter for a fresh link.");
      return;
    }
    if (questions.some((q) => !q.answer_text.trim())) {
      setError("Please answer all questions before submitting.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiFetchJson(`/api/screening-tests/${test.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          answers: questions.map((q) => ({ question_id: q.id, answer_text: q.answer_text })),
        }),
      });
      dirtyRef.current = false;
      try {
        window.localStorage.removeItem(localDraftKey(testId));
      } catch {
        // ignore
      }
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to submit screening test");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f5f7f6] px-4 py-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-sm">
          <div className="flex items-center justify-between gap-3 bg-[#0d3b38] px-6 py-4 text-white">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-white p-1">
                <BrandLogo size={30} alt="Aasthix Talent" />
              </div>
              <div>
                <div className="text-sm font-semibold">Aasthix Talent</div>
                <div className="text-[11px] text-teal-100/90">Pre-Interview Screening Assessment</div>
              </div>
            </div>
            {test?.status === "pending" ? (
              <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-teal-50">
                Time left: {remainingText}
              </span>
            ) : test?.status === "submitted" ? (
              <span className="rounded-full bg-emerald-500/20 px-3 py-1 text-xs font-semibold text-emerald-100">
                Submitted
              </span>
            ) : test?.status === "expired" ? (
              <span className="rounded-full bg-rose-500/20 px-3 py-1 text-xs font-semibold text-rose-100">
                Expired
              </span>
            ) : null}
          </div>

          {loading ? (
            <div className="space-y-3 p-6" role="status" aria-label="Loading screening test">
              <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
              <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
              <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
            </div>
          ) : test ? (
            <div className="p-6">
              <h1 className="text-xl font-semibold text-[#0d3b38]">{test.job_title}</h1>
              <p className="mt-0.5 text-sm text-slate-600">Candidate: {test.candidate_name}</p>
              {test.status === "pending" ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    Answers autosave on this device. You can close and resume with the same link until you submit once.
                  </span>
                  {saveStatus !== "idle" ? (
                    <span className="font-medium text-[#0f766e]" aria-live="polite">
                      {saveStatus === "saving"
                        ? "Saving draft…"
                        : saveStatus === "saved"
                          ? "Draft saved"
                          : "Saved locally on this browser"}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {warn30 ? (
          <div
            role="status"
            aria-live="polite"
            className={[
              "rounded-xl border px-4 py-3 text-sm font-medium",
              warn5 ? "border-rose-200 bg-rose-50 text-rose-900" : "border-amber-200 bg-amber-50 text-amber-900",
            ].join(" ")}
          >
            {warn5
              ? "Less than 5 minutes left — submit soon or your link may expire."
              : "Less than 30 minutes remaining to complete this screening."}
          </div>
        ) : null}

        {error ? (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        ) : null}

        {!loading && test ? (
          <>
            {questions.length > 0 ? (
              <div className="space-y-3 rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm sm:p-6">
                {questions.map((q, idx) => (
                  <div key={q.id} className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6]/50 p-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0f766e]">
                      Q{idx + 1} · {q.question_type}
                    </div>
                    <label htmlFor={`screening-q-${q.id}`} className="mt-1 block text-sm font-semibold text-slate-900">
                      {q.question_text}
                    </label>
                    <textarea
                      id={`screening-q-${q.id}`}
                      value={q.answer_text}
                      onChange={(e) => setAnswer(q.id, e.target.value)}
                      rows={4}
                      maxLength={8000}
                      disabled={test.status !== "pending" || submitting}
                      className="mt-3 w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:bg-slate-100 disabled:text-slate-600"
                      placeholder="Write your answer..."
                    />
                  </div>
                ))}
              </div>
            ) : null}

            {test.status === "pending" ? (
              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitting || remainingMs <= 0}
                className="w-full rounded-xl bg-[#0f766e] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#0d5f59] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Submitting…" : "Submit Once"}
              </button>
            ) : test.status === "submitted" ? (
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-6 shadow-sm">
                <div className="text-sm font-semibold text-[#0d3b38]">Submission received</div>
                <p className="mt-1 text-sm text-slate-600">
                  Thank you for completing the screening test. Our recruiting team will review your submission and reach out with next steps.
                </p>
                {test.score != null ? (
                  <div className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-3 text-xs text-slate-700">
                    <div>
                      <strong>Score:</strong> {test.score} / 100
                    </div>
                    {test.feedback ? <div className="mt-1">{test.feedback}</div> : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-6 text-sm text-slate-700 shadow-sm">
                This screening test link has expired. Please reply to your recruiter’s email to request a new link.
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

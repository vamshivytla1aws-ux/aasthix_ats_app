"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { DatePicker, TimePicker } from "@/components/ui/DateTimeFields";
import SearchableSelect from "@/components/ui/SearchableSelect";

type Option = {
  id: number;
  title?: string;
  full_name?: string;
  email?: string;
};

function getDefaultWindowStartLocal() {
  const date = new Date();
  date.setMinutes(0, 0, 0);
  date.setHours(date.getHours() + 1);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  return { date: `${y}-${m}-${d}`, time: `${hh}:00` };
}

export default function AiInterviewCreate() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const paramJobId = searchParams.get("job_id") || "";
  const paramCandidateId = searchParams.get("candidate_id") || "";
  const paramApplicationId = searchParams.get("application_id") || "";

  const [initialWindow] = useState(() => getDefaultWindowStartLocal());
  const [windowStartDate, setWindowStartDate] = useState(initialWindow.date);
  const [windowStartTime, setWindowStartTime] = useState(initialWindow.time);
  const [windowHours, setWindowHours] = useState(3);
  const [jobs, setJobs] = useState<Option[]>([]);
  const [candidates, setCandidates] = useState<Option[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    job_id: paramJobId,
    candidate_id: paramCandidateId,
    application_id: paramApplicationId,
    title: "AASTHIX - AI Interview",
    instructions:
      "Answer each question clearly using examples from your experience.",
    difficulty: "MIXED",
    skills: "",
    question_count: 7,
    duration_minutes: 40,
    send_email: false,
    interview_mode: "ADAPTIVE",
    project_questions_enabled: true,
    min_project_questions: 2,
    max_followups_per_topic: 2,
    scenario_percentage: 15,
    recruiter_experience_override: "",
    coding_enabled: false,
    behavioral_enabled: false,
    allow_fundamentals_for_senior: false,
    recording_enabled: true,
    screen_share_enabled: true,
    fullscreen_required: true,
    face_monitoring_enabled: true,
    gaze_monitoring_enabled: true,
    ask_gap_justification: false,
  });

  useEffect(() => {
    let active = true;
    setLoadingOptions(true);
    void Promise.all([
      fetch("/api/jobs").then(async (r) => {
        if (!r.ok) throw new Error("Unable to load jobs");
        return r.json();
      }),
      fetch("/api/candidates").then(async (r) => {
        if (!r.ok) throw new Error("Unable to load candidates");
        return r.json();
      }),
    ])
      .then(([j, c]) => {
        if (!active) return;
        const jobList: Option[] = Array.isArray(j) ? j : j.jobs || j.data || [];
        const candidateList: Option[] = Array.isArray(c) ? c : c.candidates || c.data || [];
        setJobs(jobList);
        setCandidates(candidateList);

        if (paramJobId) {
          const foundJob = jobList.find((item) => String(item.id) === paramJobId);
          if (foundJob?.title) {
            setForm((prev) => ({
              ...prev,
              job_id: paramJobId,
              title: `AASTHIX - AI Interview - ${foundJob.title}`,
            }));
          }
        }
        if (paramCandidateId) {
          setForm((prev) => ({ ...prev, candidate_id: paramCandidateId }));
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load jobs or candidates.");
      })
      .finally(() => {
        if (active) setLoadingOptions(false);
      });
    return () => { active = false; };
  }, [paramJobId, paramCandidateId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.candidate_id) {
      setError("Please select a candidate.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const windowStart = windowStartDate && windowStartTime ? new Date(`${windowStartDate}T${windowStartTime}`) : new Date();
      if (Number.isNaN(windowStart.getTime())) {
        setError("Please select a valid interview start date and time.");
        setSaving(false);
        return;
      }
      const startDate = windowStart;
      const expiryIso = new Date(startDate.getTime() + windowHours * 60 * 60 * 1000).toISOString();
        const skillsArray = form.skills
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
        
        if (form.ask_gap_justification) {
          skillsArray.push("career gap justification");
        }

        const instructions = form.ask_gap_justification
          ? `${form.instructions}\n\nPlease justify any gaps in your employment history during the interview.`
          : form.instructions;

      const payload = {
        ...form,
        job_id: Number(form.job_id),
        candidate_id: Number(form.candidate_id),
        application_id: form.application_id ? Number(form.application_id) : null,
        skills: skillsArray,
        instructions,
        windowStart: startDate.toISOString(),
        expires_at: expiryIso,
        recruiter_experience_override:
          form.recruiter_experience_override === ""
            ? null
            : Number(form.recruiter_experience_override),
      };
      const r = await fetch("/api/ai-interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not create AI interview");
      if (d.public_url)
        sessionStorage.setItem(
          `ai-interview-link:${d.interview.id}`,
          d.public_url,
        );
      router.push(`/ai-interviews/${d.interview.id}`);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not create AI interview",
      );
      setSaving(false);
    }
  }
  const input =
    "mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-teal-100";
  return (
    <form onSubmit={submit} className="mx-auto max-w-5xl space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ats-text)]">
            Create AI Interview
          </h1>
          <p className="mt-1 text-sm text-[var(--ats-text-muted)]">
            Questions are generated from the selected job and candidate resume,
            then remain editable before activation.
          </p>
        </div>
        <Link
          href="/ai-interviews"
          className="text-sm font-semibold text-[#0f766e] hover:text-[#0d5f59]"
        >
          Back
        </Link>
      </div>
      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </div>
      )}
      {loadingOptions && (
        <div role="status" className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-500">
          Loading jobs and candidates…
        </div>
      )}
      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:grid-cols-2">
        <label className="text-sm font-semibold text-slate-700">
          Job
          <select
            required
            value={form.job_id}
            onChange={(e) => {
              const job = jobs.find(
                (item) => String(item.id) === e.target.value,
              );
              setForm({
                ...form,
                job_id: e.target.value,
                title: job?.title
                  ? `AASTHIX - AI Interview - ${job.title}`
                  : "AASTHIX - AI Interview",
              });
            }}
            className={input}
          >
            <option value="">Select job</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title}
              </option>
            ))}
          </select>
        </label>
        <div className="text-sm font-semibold text-slate-700">
          <span>Candidate</span>
          <SearchableSelect
            options={candidates.map(c => ({
              value: String(c.id),
              label: `${c.full_name} ${c.email ? `· ${c.email}` : ""}`
            }))}
            value={form.candidate_id}
            onChange={(val) => setForm({ ...form, candidate_id: val })}
            placeholder="Select candidate"
            className="mt-1"
          />
        </div>
        <label className="text-sm font-semibold text-slate-700 md:col-span-2">
          Interview title
          <input
            required
            maxLength={200}
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            className={input}
          />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Auto-filled from the selected job — you can customize it before creating.
          </span>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Interview mode
          <select
            value={form.interview_mode}
            onChange={(e) =>
              setForm({ ...form, interview_mode: e.target.value })
            }
            className={input}
          >
            <option value="ADAPTIVE">Adaptive (recommended)</option>
            <option value="FIXED">Fixed questionnaire</option>
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Difficulty
          <select
            value={form.difficulty}
            onChange={(e) => setForm({ ...form, difficulty: e.target.value })}
            className={input}
          >
            <option value="MIXED">Mixed</option>
            <option value="BEGINNER">Beginner</option>
            <option value="INTERMEDIATE">Intermediate</option>
            <option value="ADVANCED">Advanced</option>
          </select>
        </label>
        <div className="flex flex-col gap-2">
          <label className="text-sm font-semibold text-slate-700">
            Skills to evaluate
            <input
              value={form.skills}
              onChange={(e) => setForm({ ...form, skills: e.target.value })}
              placeholder="Python, system design, AWS"
              className={input}
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-600 mt-1">
            <input
              type="checkbox"
              checked={form.ask_gap_justification}
              onChange={(e) => setForm({ ...form, ask_gap_justification: e.target.checked })}
              className="rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]"
            />
            Ask for gap justification
          </label>
        </div>
        <label className="text-sm font-semibold text-slate-700">
          {form.interview_mode === "ADAPTIVE"
            ? "Maximum questions"
            : "Questions"}
          <input
            type="number"
            min={1}
            max={20}
            value={form.question_count}
            onChange={(e) =>
              setForm({ ...form, question_count: Number(e.target.value) })
            }
            className={input}
          />
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Duration (minutes)
          <input
            type="number"
            min={5}
            max={180}
            value={form.duration_minutes}
            onChange={(e) =>
              setForm({ ...form, duration_minutes: Number(e.target.value) })
            }
            className={input}
          />
        </label>
        <div className="grid grid-cols-2 gap-4">
          <div className="text-sm font-semibold text-slate-700">
            <span>Window opens (date)</span>
            <div className="mt-1">
              <DatePicker value={windowStartDate} onChange={setWindowStartDate} />
            </div>
          </div>
          <div className="text-sm font-semibold text-slate-700">
            <span>Window opens (time)</span>
            <div className="mt-1">
              <TimePicker value={windowStartTime} onChange={setWindowStartTime} />
            </div>
          </div>
        </div>
        <label className="text-sm font-semibold text-slate-700">
          Window duration (expires after)
          <select
            value={windowHours}
            onChange={(e) => setWindowHours(Number(e.target.value))}
            className={input}
          >
            <option value={1}>1 hour</option>
            <option value={2}>2 hours</option>
            <option value={3}>3 hours</option>
            <option value={4}>4 hours</option>
            <option value={6}>6 hours</option>
            <option value={12}>12 hours</option>
            <option value={24}>24 hours</option>
            <option value={48}>2 days</option>
            <option value={168}>7 days</option>
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700 md:col-span-2">
          Instructions
          <textarea
            rows={4}
            value={form.instructions}
            onChange={(e) => setForm({ ...form, instructions: e.target.value })}
            className={input}
          />
        </label>
      </section>
      {form.interview_mode === "ADAPTIVE" && (
        <section className="rounded-2xl border border-teal-200 bg-teal-50/50 p-5 shadow-sm">
          <div>
            <h2 className="font-bold text-slate-950">
              Adaptive interview configuration
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              The server asks one evidence-based question at a time. Internal
              scores and strategy are never shown to the candidate.
            </p>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-4">
            <label className="text-sm font-semibold text-slate-700">
              Minimum project questions
              <input
                type="number"
                min={0}
                max={10}
                value={form.min_project_questions}
                onChange={(e) =>
                  setForm({
                    ...form,
                    min_project_questions: Number(e.target.value),
                  })
                }
                className={input}
              />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Max follow-ups per topic
              <input
                type="number"
                min={0}
                max={5}
                value={form.max_followups_per_topic}
                onChange={(e) =>
                  setForm({
                    ...form,
                    max_followups_per_topic: Number(e.target.value),
                  })
                }
                className={input}
              />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Scenario coverage %
              <input
                type="number"
                min={0}
                max={50}
                value={form.scenario_percentage}
                onChange={(e) =>
                  setForm({
                    ...form,
                    scenario_percentage: Number(e.target.value),
                  })
                }
                className={input}
              />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Relevant experience override
              <input
                type="number"
                min={0}
                max={50}
                step="0.5"
                value={form.recruiter_experience_override}
                onChange={(e) =>
                  setForm({
                    ...form,
                    recruiter_experience_override: e.target.value,
                  })
                }
                placeholder="Use resume"
                className={input}
              />
            </label>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                ["project_questions_enabled", "Ask about resume projects"],
                ["coding_enabled", "Enable coding questions"],
                ["behavioral_enabled", "Enable behavioural questions"],
                [
                  "allow_fundamentals_for_senior",
                  "Allow fundamentals for senior candidates",
                ],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center gap-2 rounded-xl border border-teal-200 bg-white p-3 text-sm text-slate-700"
              >
                <input
                  type="checkbox"
                  checked={form[key]}
                  onChange={(e) =>
                    setForm({ ...form, [key]: e.target.checked })
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </section>
      )}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-bold text-slate-900">Interview controls</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {(
            [
              ["recording_enabled", "Record camera and mic"],
              ["screen_share_enabled", "Require screen share"],
              ["fullscreen_required", "Require fullscreen"],
              ["face_monitoring_enabled", "Face presence"],
              ["gaze_monitoring_enabled", "Approx. looking away"],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 text-sm text-slate-700"
            >
              <input
                type="checkbox"
                checked={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
      </section>
      <section className="rounded-2xl border border-teal-200 bg-teal-50/60 p-5 shadow-sm">
        <h2 className="font-bold text-slate-900 flex items-center gap-2">
          Candidate invitation
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Optionally send an email to the candidate right away. Leave unchecked to review and edit generated questions first.
        </p>
        <div className="mt-3">
          <label className="flex items-center gap-3 rounded-xl border border-teal-200 bg-white p-3.5 text-sm font-semibold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={form.send_email}
              onChange={(e) => setForm({ ...form, send_email: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]"
            />
            Send invitation email with AI link to candidate immediately
          </label>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          disabled={saving || loadingOptions}
          className="rounded-xl bg-[#0f766e] px-6 py-3 text-sm font-bold text-white shadow-sm hover:bg-[#0d5f59] disabled:opacity-50"
        >
          {saving
            ? "Creating and generating questions..."
            : form.send_email
              ? "Create and send interview email to candidate"
              : "Create and generate questions"}
        </button>
      </div>
    </form>
  );
}

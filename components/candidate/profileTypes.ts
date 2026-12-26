export type CandidateApplication = {
  id: number;
  job_id: number;
  job_title: string | null;
  job_company: string | null;
  stage: string;
  updated_at: string;
  interview_datetime: string | null;
  interview_substatus: string | null;
  current_interview_round_order: number | null;
  current_interview_round_label: string | null;
  interview_round_total: number;
  meet_link: string | null;
  calendar_sync_status: string | null;
  assigned_recruiter_user_id: number | null;
  assigned_recruiter_name: string | null;
};

export type AiResumeAnalysis = {
  summary?: string | null;
  skills?: string[];
  gaps?: Array<{
    startDate: string;
    endDate: string;
    reason?: string | null;
  }>;
  experience_breakdown?: Array<{
    technology: string;
    years: number;
    percentage_proficiency?: number;
    is_it?: boolean;
  }>;
  pii_redacted?: boolean;
};

export type Candidate = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  linkedin_url: string | null;
  website_url: string | null;
  location: string | null;
  location_source?: "parsed" | "manual" | null;
  skills: string | null;
  domain_tags?: string[] | null;
  source?: string | null;
  created_at?: string | null;
  current_salary: number | string | null;
  expected_salary: number | string | null;
  notice_period: string | null;
  status: "Active" | "Placed";
  resume_url: string | null;
  job_title: string | null;
  stage: string | null;
  current_interview_round_order?: number | null;
  current_interview_round_label?: string | null;
  interview_round_total?: number | null;
  interview_round_status?: string | null;
  interview_substatus?: "scheduled" | "completed_followup" | "no_show" | "cancelled" | null;
  interview_completed_at?: string | null;
  interview_status_note?: string | null;
  latest_application_id?: number | null;
  meet_link?: string | null;
  calendar_sync_status?: string | null;
  calendar_sync_error?: string | null;
  calendar_organizer_email?: string | null;
  onboarding_status?: string | null;
  can_edit?: boolean;
  ai_resume_analysis?: AiResumeAnalysis | null;
};

export type TimelineItem = {
  id: number;
  type:
    | "Applied"
    | "Interview"
    | "Selected"
    | "Rejected"
    | "Screening"
    | "Screening Failed"
    | "stage_move"
    | "interview_schedule"
    | "interview_reschedule"
    | "invite_sent"
    | "interview_outcome"
    | "record_updated"
    | "onboarding_link_sent"
    | "onboarding_started"
    | "onboarding_submitted"
    | "onboarding_exported"
    | "whatsapp_sent"
    | "whatsapp_received";
  description: string;
  created_at: string;
};

export type NoteItem = {
  id: number;
  candidate_id: number;
  note: string;
  created_at: string;
};

export type OnboardingPacket = {
  id: number;
  application_id: number;
  status: string;
  created_at: string;
  submitted_at: string | null;
  exported_at: string | null;
  job_title: string | null;
};

export type ScreeningEvaluation = {
  test_id: number;
  application_id: number;
  status: string;
  stage: string | null;
  job_title: string | null;
  score: number | null;
  quality_flag: string | null;
  feedback: string | null;
  strengths: string | null;
  weaknesses: string | null;
  submitted_at: string | null;
  expires_at: string;
  answers: Array<{
    question_id: number;
    question_type: string;
    question_text: string;
    answer_text: string;
  }>;
};

export type InterviewRubricItem = {
  question_id: number;
  question: string;
  category: string;
  asked: boolean;
  notes: string | null;
  rating?: number | null;
};

export type DispositionFeedbackItem = {
  id: number;
  label: string;
  notes: string | null;
  created_at: string;
  job_title: string | null;
};

export type SimilarJobMatch = {
  job_id: number;
  title: string;
  company: string | null;
  location: string | null;
  match_score: number;
  already_applied: boolean;
  application_stage: string | null;
  match_source?: "table" | "embedding";
};

export type CandidateProfileResponse = {
  candidate: Candidate;
  applications?: CandidateApplication[];
  timeline: TimelineItem[];
  notes: NoteItem[];
  onboarding_packets?: OnboardingPacket[];
  screeningEvaluation?: ScreeningEvaluation | null;
  interviewRubricFeedback?: InterviewRubricItem[];
  dispositionFeedback?: DispositionFeedbackItem[];
  similarJobMatches?: SimilarJobMatch[];
};

export const PROFILE_TABS = [
  { id: "overview", label: "Overview & Resume" },
  { id: "notes_activity", label: "Notes & Activity" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "interviews", label: "Interviews" },
  { id: "screening_feedback", label: "Screening & Feedback" },
  { id: "similar", label: "Similar Jobs" },
  { id: "ai_analysis", label: "AI Analysis" },
  { id: "offers", label: "Offers" },
  { id: "onboarding", label: "Onboarding" },
] as const;

export type ProfileTabId = (typeof PROFILE_TABS)[number]["id"];

export function formatINR(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  let num: number;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return "—";
    if (/^(nan|null|undefined|infinity|-infinity)$/i.test(trimmed)) return "—";
    const parsed = Number(trimmed.replace(/,/g, ""));
    if (!Number.isFinite(parsed)) return trimmed;
    num = parsed;
  } else {
    if (!Number.isFinite(value)) return "—";
    num = value;
  }
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 0,
    }).format(num);
  } catch {
    return `₹${Math.round(num).toLocaleString("en-IN")}`;
  }
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}

export function formatDateTimeIST(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function extractResumeFileName(url: string | null | undefined): string {
  if (!url) return "resume";
  const cleaned = url.split("?")[0].split("#")[0];
  const last = cleaned.split("/").filter(Boolean).pop();
  if (!last) return "resume";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export function stageBadgeClass(stage: string | null | undefined): string {
  const s = (stage || "").toLowerCase();
  if (s === "selected" || s === "placed" || s === "joined") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300";
  }
  if (s === "interview") {
    return "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/60 dark:bg-sky-950/40 dark:text-sky-300";
  }
  if (s === "screening") {
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300";
  }
  if (s === "rejected" || s === "screening failed") {
    return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300";
  }
  return "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
}

export function formatApplicationStageLabel(app: CandidateApplication): string {
  if (app.stage === "Interview" && app.current_interview_round_order != null) {
    if (app.interview_round_total > 0) {
      return `Interview R${app.current_interview_round_order}/${app.interview_round_total}`;
    }
    return `Interview R${app.current_interview_round_order}`;
  }
  return app.stage || "Applied";
}

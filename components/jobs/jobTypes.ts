import { REQUISITION_WORKFLOW_STEPS, normalizeRequisitionStep, type RequisitionWorkflowStep } from "@/lib/requisitionWorkflow";

export type JobStageCounts = {
  applied: number;
  screening: number;
  screening_failed: number;
  interview: number;
  selected: number;
  rejected: number;
};

export type JobRow = {
  id: number;
  title: string;
  company: string;
  location: string;
  status: string;
  open_positions?: number | null;
  employment_type?: string | null;
  experience_requirement?: string | null;
  description?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  created_by_user_id?: number | null;
  owner_name?: string | null;
  vendor_id?: number | null;
  vendor_name?: string | null;
  can_edit?: boolean;
  application_count?: number;
  stage_counts?: JobStageCounts;
};

export type JobRiskRow = {
  entity_id: number;
  risk_score: number;
};

export type JdTemplateItem = {
  id: number;
  title: string;
  department: string | null;
  employment_type: string;
  experience_requirement: string | null;
  description: string;
  created_by_user_id?: number | null;
  created_at?: string | null;
};

export const JOB_STATUS_STEPS = REQUISITION_WORKFLOW_STEPS;

export const EMPLOYMENT_TYPES = [
  "Full Time",
  "Part Time",
  "Contract",
  "Internship",
  "Freelance",
] as const;

const ALLOWED_TRANSITIONS: Record<RequisitionWorkflowStep, RequisitionWorkflowStep[]> = {
  Draft: ["Pending Approval", "Open", "Closed"],
  "Pending Approval": ["Open", "Draft", "Closed"],
  Open: ["On Hold", "Filled", "Closed"],
  "On Hold": ["Open", "Closed"],
  Filled: ["Open", "Closed"],
  Closed: ["Draft", "Open"],
};

export function allowedJobStatusTargets(current: string | null | undefined): RequisitionWorkflowStep[] {
  const step = normalizeRequisitionStep(current);
  return ALLOWED_TRANSITIONS[step] ?? ["Open", "Closed"];
}

export function jobStatusOptionsForSelect(current: string | null | undefined): RequisitionWorkflowStep[] {
  const normalized = normalizeRequisitionStep(current);
  return [normalized, ...allowedJobStatusTargets(normalized)];
}

export function jobStatusPillClass(status: string | null | undefined): string {
  const s = normalizeRequisitionStep(status);
  switch (s) {
    case "Open":
      return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300";
    case "Pending Approval":
      return "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800/60 dark:bg-indigo-950/40 dark:text-indigo-300";
    case "On Hold":
      return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300";
    case "Filled":
      return "border-teal-200 bg-teal-50 text-[#0f766e] dark:border-teal-800/60 dark:bg-teal-950/40 dark:text-teal-300";
    case "Closed":
      return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300";
    case "Draft":
    default:
      return "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
  }
}

export function jobDaysOpen(createdAt: string | null | undefined): number {
  if (!createdAt) return 0;
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86_400_000));
}

export function initialsFromName(name: string | null | undefined): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}

export function formatIstDateTimeTooltip(value: string | null | undefined, prefix = "Added"): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return undefined;
  try {
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(d);
    return `${prefix} ${formatted} IST`;
  } catch {
    return `${prefix} ${d.toLocaleString()}`;
  }
}

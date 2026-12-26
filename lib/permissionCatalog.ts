import type { BoardPermissionKey } from "@/lib/rbac";

export type PermissionModule = {
  id: string;
  label: string;
  description: string;
  view: BoardPermissionKey[];
  manage: BoardPermissionKey[];
  advanced?: BoardPermissionKey[];
};

export const PERMISSION_CATALOG: PermissionModule[] = [
  { id: "dashboard", label: "Dashboard", description: "Main workspace home and overview.", view: ["dashboard.view"], manage: [] },
  { id: "candidates", label: "Candidates", description: "Candidate profiles, resumes, and communication.", view: ["candidates.view"], manage: ["candidates.manage"] },
  { id: "jobs", label: "Jobs", description: "Jobs, hiring teams, approvals, and requisition details.", view: ["jobs.view"], manage: ["jobs.manage", "approvals.manage"] },
  { id: "pipeline", label: "Pipeline", description: "Applications and candidate stage movement.", view: ["pipeline.view"], manage: ["pipeline.manage"] },
  { id: "clients", label: "Clients", description: "Client accounts, agreements, and SPOC contacts (uses legacy vendors.* keys).", view: ["vendors.view"], manage: ["vendors.manage"] },
  { id: "interviews", label: "Interviews", description: "Human interview schedules, alerts, and decisions.", view: ["interviews.view", "alerts.view"], manage: ["interviews.manage"] },
  { id: "ai_interviews", label: "AI Interviews", description: "AI interview creation, review, and media.", view: ["ai_interviews.view"], manage: ["ai_interviews.create", "ai_interviews.update", "ai_interviews.review"], advanced: ["ai_interviews.cancel", "ai_interviews.delete", "ai_interviews.delete_recording"] },
  {
    id: "role_views",
    label: "Workspace Views",
    description: "Role-scoped dashboards and calendar views.",
    view: ["recruiter.view", "hiring_manager.view", "coordinator.view", "team_calendar.view"],
    manage: ["team_calendar.manage"],
  },
  {
    id: "hrms",
    label: "HRMS",
    description: "Employee directory, attendance, leave, timesheets, documents, onboarding, payroll, and performance.",
    view: [
      "employee_directory.view_self",
      "employee_directory.view_team",
      "employee_directory.view_all",
      "attendance.view_self",
      "attendance.view_all",
      "timesheet.view_self",
      "timesheet.view_all",
      "leave.view_self",
      "documents.view_self",
      "documents.view_team",
      "documents.view_all",
      "onboarding_exit.view_self",
      "onboarding_exit.view_team",
      "onboarding_exit.view_all",
      "performance.view_self",
      "performance.view_team",
      "performance.view_all",
      "salary.view",
    ],
    manage: [
      "employee_directory.manage",
      "attendance.manage_self",
      "attendance.manage_all",
      "attendance_rules.manage",
      "attendance_corrections.manage",
      "wfh.manage",
      "timesheet.manage_self",
      "timesheet.manage_all",
      "leave.apply_self",
      "leave.approve_team",
      "leave.manage_policy",
      "documents.manage",
      "onboarding_exit.manage",
      "performance.manage",
    ],
    advanced: ["payroll.run", "payroll.approve", "salary.manage"],
  },
  { id: "finance", label: "Finance", description: "Finance dashboards and ledger management.", view: ["finance.view"], manage: ["finance.manage"], advanced: ["finance.post", "finance.lock", "finance.restore"] },
  { id: "more_modules", label: "More Modules", description: "Top-bar More menu: Activity Center, Screening, Training, Roadmap, Recruiter Copilot, Recruiter Workload, and AI Governance.", view: ["more_modules.view"], manage: [] },
  { id: "chat", label: "Chat", description: "Workspace chat and calls.", view: ["chat.view"], manage: [] },
  { id: "analytics", label: "Analytics", description: "Hiring analytics and reports.", view: ["analytics.view"], manage: [] },
  { id: "settings", label: "Settings", description: "Workspace configuration.", view: ["settings.view"], manage: ["settings.manage"] },
  { id: "access", label: "User Administration", description: "Users, invitations, audit, and access control.", view: ["access_control.view", "audit.view"], manage: ["access_control.manage"] },
];

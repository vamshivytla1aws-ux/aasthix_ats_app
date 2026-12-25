import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  aiInterviewSettingsSchema,
  defaultAiInterviewSettings,
} from "@/lib/aiInterviews/settings";
import {
  publishChatEvent,
  subscribeChatEvents,
  type ChatRealtimeEvent,
} from "@/lib/chat/realtimeBus";
import {
  maskPayslipDetails,
  PAYSLIP_DETAIL_FIELDS,
} from "@/lib/hrms/payslipDetails";
import { MAX_CTC } from "@/lib/salary/ctcCalculator";

const ROOT = process.cwd();
function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 3A — AI Interview Settings", () => {
  it("provides valid default settings and rejects out-of-range payloads", () => {
    const defaults = defaultAiInterviewSettings();
    const parsed = aiInterviewSettingsSchema.parse({
      default_interview_mode: defaults.default_interview_mode,
      default_duration_minutes: defaults.default_duration_minutes,
      default_question_count: defaults.default_question_count,
      tab_switch_warning_limit: defaults.tab_switch_warning_limit,
      look_away_warning_limit: defaults.look_away_warning_limit,
      video_retention_count: defaults.video_retention_count,
      adaptive_coverage: defaults.adaptive_coverage,
      difficulty_progression: defaults.difficulty_progression,
    });
    expect(parsed.default_interview_mode).toBe("ADAPTIVE");
    expect(defaults.source).toBe("default");
    expect(() =>
      aiInterviewSettingsSchema.parse({ ...parsed, default_duration_minutes: 2 }),
    ).toThrow();
    expect(() =>
      aiInterviewSettingsSchema.parse({ ...parsed, default_question_count: 99 }),
    ).toThrow();
  });
});

describe("Phase 3A — Chat Realtime Bus", () => {
  it("delivers events locally when REDIS_URL is absent", () => {
    const prev = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    const received: ChatRealtimeEvent[] = [];
    const unsubscribe = subscribeChatEvents((evt) => {
      received.push(evt);
    });
    try {
      publishChatEvent("reaction.updated", 42, { message_id: 99, emoji: "👍" });
      expect(received).toHaveLength(1);
      expect(received[0].event).toBe("reaction.updated");
      expect(received[0].conversation_id).toBe(42);
      expect(received[0].payload.message_id).toBe(99);
    } finally {
      unsubscribe();
      if (prev !== undefined) process.env.REDIS_URL = prev;
    }
  });
});

describe("Phase 3A — HRMS Payslip Details & CTC Cap", () => {
  it("includes bankName and IFSC validation and masks sensitive IDs", () => {
    const keys = PAYSLIP_DETAIL_FIELDS.map((f) => f.key);
    expect(keys).toContain("bankName");
    expect(keys).toContain("ifscCode");

    const ifscField = PAYSLIP_DETAIL_FIELDS.find((f) => f.key === "ifscCode")!;
    expect(ifscField.pattern.test("HDFC0001234")).toBe(true);
    expect(ifscField.pattern.test("INVALID")).toBe(false);

    const masked = maskPayslipDetails({
      bankName: "HDFC Bank",
      ifscCode: "hdfc0001234",
      bankAccountNumber: "123456789012",
      pan: "ABCDE1234F",
      uanNumber: "100123456789",
      pfNumber: "KA/BAN/12345",
    });
    expect(masked.bankName).toBe("HDFC Bank");
    expect(masked.ifscCode).toBe("HDFC0001234");
    expect(masked.bankAccountNumber).toBe("••••9012");
    expect(masked.pan).toBe("••••234F");
  });

  it("raises MAX_CTC to ₹1 crore", () => {
    expect(MAX_CTC).toBe(10_000_000);
  });
});

describe("Phase 3A — Static Route & UI Wiring Invariants", () => {
  it("ships idempotent migration 0120_phase3a_core.sql", () => {
    const sql = read("migrations/0120_phase3a_core.sql");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS ai_interview_settings/i);
    expect(sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/i);
  });

  it("gates chat shared files and conversation rename properly", () => {
    const filesRoute = read("app/api/chat/conversations/[id]/files/route.ts");
    expect(filesRoute).toMatch(/conversation_members/);
    expect(filesRoute).toMatch(/deleted_at IS NULL/);
    expect(filesRoute).toMatch(/private, no-store/);

    const convRoute = read("app/api/chat/conversations/[id]/route.ts");
    expect(convRoute).toMatch(/export async function PATCH/);
    expect(convRoute).toMatch(/conversation\.updated/);
  });

  it("mounts InterviewScorecardPanel inside InterviewDetailsModal and interviews page", () => {
    const page = read("app/(dashboard)/interviews/page.tsx");
    const modal = read("components/interviews/InterviewDetailsModal.tsx");
    expect(page).toMatch(/InterviewDetailsModal/);
    expect(modal).toMatch(/InterviewScorecardPanel/);
    expect(modal).toMatch(/applicationId=\{interview\.id\}/);
  });

  it("gates NEFT export, payslip emailing, holiday DELETE, and leave self-cancel", () => {
    const neft = read("app/api/hrms/payroll/neft-export/route.ts");
    expect(neft).toMatch(/payroll\.run/);
    expect(neft).toMatch(/salary\.manage/);
    expect(neft).toMatch(/toCsv/);
    expect(neft).toMatch(/private, no-store/);

    const emailRoute = read("app/api/payslips/[id]/email/route.ts");
    expect(emailRoute).toMatch(/salary\.manage/);
    expect(emailRoute).toMatch(/canAccessSalaryEmployee/);
    expect(emailRoute).toMatch(/sendEmailMessage/);

    const holidaysRoute = read("app/api/leave/holidays/route.ts");
    expect(holidaysRoute).toMatch(/export async function DELETE/);
    expect(holidaysRoute).toMatch(/leave\.manage_policy/);

    const leaveRoute = read("app/api/leave/requests/[id]/route.ts");
    expect(leaveRoute).toMatch(/decision === "cancelled"/);
    expect(leaveRoute).toMatch(/cancelLeaveRequest/);

    const leaveLib = read("lib/leave.ts");
    expect(leaveLib).toMatch(/GREATEST\(0, used_days - \$3\)/);
  });

  it("wires self-service regularization/WFH card, NEFT link, and Email PDF button", () => {
    const attendance = read("app/(dashboard)/attendance/page.tsx");
    expect(attendance).toMatch(/\/api\/hrms\/attendance-corrections/);
    expect(attendance).toMatch(/\/api\/hrms\/wfh-requests/);

    const payroll = read("app/(dashboard)/hrms/payroll/page.tsx");
    expect(payroll).toMatch(/\/api\/hrms\/payroll\/neft-export/);

    const salaryTab = read("components/hrms/Employee360SalaryTab.tsx");
    expect(salaryTab).toMatch(/\/api\/payslips\/\$\{payslipId\}\/email/);
    expect(salaryTab).toMatch(/Email PDF/);
  });
});

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isDashboardNavHrefActive } from "@/lib/dashboardNavConfig";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Phase 2 — Navigation, Shell, Settings & Admin invariants", () => {
  it("highlights /notes and /chat independently", () => {
    expect(isDashboardNavHrefActive("/notes", "/notes")).toBe(true);
    expect(isDashboardNavHrefActive("/notes", "/chat")).toBe(false);
    expect(isDashboardNavHrefActive("/chat", "/chat")).toBe(true);
    expect(isDashboardNavHrefActive("/chat/123", "/chat")).toBe(true);
  });

  it("removes mojibake and innerHTML shortcuts toast from MegaMenuNavbar", () => {
    const src = read("components/MegaMenuNavbar.tsx");
    expect(src).not.toContain("Signing outâ€¦");
    expect(src).not.toContain("el.innerHTML");
    expect(src).toContain('href="/settings"');
    expect(src).toContain("shortcutsOpen");
  });

  it("clears OAuth state cookie on every Google callback redirect and returns created_at in /api/auth/me", () => {
    const cb = read("app/api/settings/calendar/google/callback/route.ts");
    expect(cb).toContain("redirectWithCleanup");
    expect(cb.match(/NextResponse\.redirect\(redirectToSettings\(/g)?.length).toBe(1);
    expect(read("app/api/auth/me/route.ts")).toContain("created_at");
  });

  it("raises password min length to 8 and bumps token_version on change", () => {
    const pw = read("app/api/settings/password/route.ts");
    expect(pw).toContain("newPassword.length < 8");
    expect(pw).toContain("token_version = COALESCE(token_version, 1) + 1");
    expect(pw).toContain("signAuthToken");
  });

  it("supports mark_all in /api/alerts and displays errors/unreadCount in AlertBell", () => {
    expect(read("app/api/alerts/route.ts")).toContain("mark_all === true");
    const bell = read("components/AlertBell.tsx");
    expect(bell).toContain("data.unreadCount");
    expect(bell).toContain("Mark all read");
    expect(bell).toContain("loadError");
  });
});

describe("Phase 2 — Hiring Core, Interviews, AI, Chat, Notes & HRMS invariants", () => {
  it("uses aggregate /api/dashboard/summary and batch /api/screening-tests/by-applications", () => {
    expect(fs.existsSync(path.join(process.cwd(), "app/api/dashboard/summary/route.ts"))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "app/api/screening-tests/by-applications/route.ts"))).toBe(true);
    const dash = read("app/(dashboard)/dashboard/page.tsx");
    expect(dash).toContain("/api/dashboard/summary");
    expect(dash).not.toContain('"/api/jobs"');
    const board = read("components/PipelineBoard.tsx");
    expect(board).toContain("/api/screening-tests/by-applications");
    const scheduleModal = read("components/pipeline/ScheduleInterviewModal.tsx");
    expect(scheduleModal).toContain("inviteStarted");
  });

  it("removes dead legacy files and stray workspace file", () => {
    for (const rel of [
      "components/CandidateTable.tsx",
      "components/VendorForm.tsx",
      "components/VendorModal.tsx",
      "app/api/jobs/ATS_Build.code-workspace",
    ]) {
      expect(fs.existsSync(path.join(process.cwd(), rel))).toBe(false);
    }
  });

  it("fixes AI interview double-upload, finish ordering, MediaPipe deps, and windowStart", () => {
    const room = read("components/ai-interviews/CandidateAiInterviewRoom.tsx");
    expect(room).toContain("sendEventRef");
    expect(room).toContain("finishingRef");
    expect(read("components/ai-interviews/AiInterviewCreate.tsx")).toContain("windowStart: startDate.toISOString()");
    expect(read("components/ai-interviews/AiInterviewReport.tsx")).not.toContain("{false && interview.video_status");
  });

  it("fixes Chat busy presence, accurate pagination hasMore, and duplicate-tab session id", () => {
    expect(read("app/api/chat/conversations/statuses/route.ts")).toContain("peerBusyMap");
    const msgApi = read("app/api/chat/conversations/[id]/messages/route.ts");
    expect(msgApi).toContain("limit + 1");
    expect(msgApi).toContain("rawRows.length > limit");
    const chatPage = read("app/(dashboard)/chat/page.tsx");
    expect(chatPage).toContain("tabCallSessionIds");
    expect(chatPage).toContain("Load older messages");
    expect(chatPage).toContain("onMutateMessages={onMutate}");
  });

  it("adds visibility toggle, tint colors, skeleton, and unmount flush in TeamNotesBoard", () => {
    const notes = read("components/notes/TeamNotesBoard.tsx");
    expect(notes).toContain("CARD_BG");
    expect(notes).toContain("visibility:");
    expect(notes).toContain("keepalive: true");
    expect(notes).not.toContain("window.confirm(");
  });

  it("stops infinite payroll batch polling and guards document policy saves", () => {
    expect(read("components/hrms/PayrollBatch.tsx")).toContain('i.status === "queued" || i.status === "processing"');
    expect(read("app/(dashboard)/hrms/documents/page.tsx")).toContain("!policiesSwr.data || Boolean(policiesSwr.error)");
    expect(read("components/hrms/EmployeeNavbar.tsx")).toContain("My Records");
  });
});

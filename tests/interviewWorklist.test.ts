import { describe, expect, it } from "vitest";
import { interviewMatchesPreset } from "@/lib/interviewWorklist";

describe("dashboard and interview worklist filters", () => {
  const scheduled = { stage: "Interview", interview_scheduled: true, interview_substatus: "scheduled" };
  const now = Date.parse("2026-12-20T19:15:00Z");

  it("uses the India calendar day even when the UTC date differs", () => {
    expect(interviewMatchesPreset({ ...scheduled, interview_datetime: "2026-12-20T18:29:00Z" }, "today", now)).toBe(false);
    expect(interviewMatchesPreset({ ...scheduled, interview_datetime: "2026-12-20T18:30:00Z" }, "today", now)).toBe(true);
    expect(interviewMatchesPreset({ ...scheduled, interview_datetime: "2026-12-21T18:30:00Z" }, "today", now)).toBe(false);
  });

  it("keeps scheduled and completed items in their respective queues", () => {
    const earlier = { ...scheduled, interview_datetime: "2026-12-20T19:00:00Z" };
    expect(interviewMatchesPreset(earlier, "overdue", now)).toBe(true);
    expect(interviewMatchesPreset({ ...earlier, interview_substatus: "cancelled" }, "overdue", now)).toBe(false);
    expect(interviewMatchesPreset({ ...earlier, interview_substatus: "completed_followup" }, "completed", now)).toBe(true);
    expect(interviewMatchesPreset({ ...earlier, interview_datetime: "2026-12-20T20:30:00Z" }, "upcoming", now)).toBe(false);
  });
});

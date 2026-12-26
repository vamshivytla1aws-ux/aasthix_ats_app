import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  canManageTeamCalendarEvent,
  normalizeDateOnly,
} from "@/lib/teamCalendar";
import { kolkataLocalToUtcIso } from "@/lib/timezones";
import type { AuthAccess } from "@/lib/rbac";

function readRepo(rel: string) {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function makeAccess(overrides: Partial<AuthAccess> = {}): AuthAccess {
  return {
    user_id: 10,
    email: "recruiter@example.com",
    full_name: "Recruiter",
    role: "recruiter",
    access_scope: "own",
    permissions: {
      "team_calendar.view": true,
      "team_calendar.manage": true,
    },
    ...overrides,
  } as AuthAccess;
}

describe("Team Calendar reliability & security", () => {
  it("rejects rollover and out-of-range IST dates/times in kolkataLocalToUtcIso", () => {
    expect(kolkataLocalToUtcIso("2026-02-31", "10:00")).toBeNull();
    expect(kolkataLocalToUtcIso("2026-04-31", "10:00")).toBeNull();
    expect(kolkataLocalToUtcIso("2026-13-01", "10:00")).toBeNull();
    expect(kolkataLocalToUtcIso("2026-06-10", "25:00")).toBeNull();
    expect(kolkataLocalToUtcIso("2026-06-10", "10:60")).toBeNull();
    expect(kolkataLocalToUtcIso("2026-06-10", "10:00")).toBe("2026-06-10T04:30:00.000Z");
  });

  it("normalizes DATE strings and Date objects cleanly", () => {
    expect(normalizeDateOnly("2026-12-31")).toBe("2026-12-31");
    expect(normalizeDateOnly("2026-12-31T00:00:00.000Z")).toBe("2026-12-31");
    expect(normalizeDateOnly(new Date("2026-12-31T00:00:00.000Z"))).toBe("2026-12-31");
    expect(normalizeDateOnly("2026-02-30")).toBeNull();
    expect(normalizeDateOnly("")).toBeNull();
  });

  it("enforces creator/admin/owner ownership and blocks editing cancelled events", () => {
    const creator = makeAccess({ user_id: 10, role: "recruiter" });
    const otherRecruiter = makeAccess({ user_id: 20, role: "recruiter" });
    const admin = makeAccess({ user_id: 99, role: "admin" });
    const viewOnly = makeAccess({
      user_id: 10,
      role: "recruiter",
      permissions: { "team_calendar.view": true, "team_calendar.manage": false },
    });

    expect(canManageTeamCalendarEvent(creator, { created_by_user_id: 10, status: "scheduled" })).toBe(true);
    expect(canManageTeamCalendarEvent(otherRecruiter, { created_by_user_id: 10, status: "scheduled" })).toBe(false);
    expect(canManageTeamCalendarEvent(admin, { created_by_user_id: 10, status: "scheduled" })).toBe(true);
    expect(canManageTeamCalendarEvent(creator, { created_by_user_id: 10, status: "cancelled" })).toBe(false);
    expect(canManageTeamCalendarEvent(admin, { created_by_user_id: 10, status: "cancelled" })).toBe(false);
    expect(canManageTeamCalendarEvent(viewOnly, { created_by_user_id: 10, status: "scheduled" })).toBe(false);
  });

  it("keeps security invariants in lib/teamCalendar.ts, API routes, and page.tsx", () => {
    const lib = readRepo("lib/teamCalendar.ts");
    expect(lib).toContain("::bigint[]");
    expect(lib).not.toContain("::int[]");
    expect(lib).toContain("sanitizeHttpUrl");

    const idRoute = readRepo("app/api/team-calendar/events/[id]/route.ts");
    expect(idRoute).toContain("parsePositiveInt");
    expect(idRoute).toContain("private, no-store");
    expect(idRoute).toContain("checkSlidingRateLimit");

    const page = readRepo("app/(dashboard)/team-calendar/page.tsx");
    expect(page).toContain("atsIsoDate");
    expect(page).toContain("sanitizeHttpUrl");
    expect(page).toContain("canManage");
    expect(page).toContain("#0f766e");
  });

  it("applies migration 0138 idempotently on PGlite and enforces indexes & checks", async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE TABLE users (id BIGSERIAL PRIMARY KEY, full_name TEXT, email TEXT);`);
      await db.exec(readRepo("migrations/0071_team_calendar_events.sql"));

      const mig0138 = readRepo("migrations/0138_team_calendar_indexes_and_checks.sql");
      await db.exec(mig0138);
      await db.exec(mig0138);

      const idx = await db.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'team_calendar_events'`
      );
      const names = idx.rows.map((r) => r.indexname);
      expect(names).toContain("idx_team_calendar_events_status_start_at");
      expect(names).toContain("idx_team_calendar_events_creator_start_idx");
      expect(names).toContain("idx_team_calendar_events_updated_by_idx");

      // Valid insert works.
      await db.exec(`
        INSERT INTO team_calendar_events (title, start_at, end_at, recurrence, recurrence_until)
        VALUES ('Sync', '2026-12-26T04:30:00Z', '2026-12-26T05:00:00Z', 'weekly', '2027-01-31');
      `);

      // Invalid end_at <= start_at rejected.
      await expect(
        db.exec(`
          INSERT INTO team_calendar_events (title, start_at, end_at)
          VALUES ('Bad Time', '2026-12-26T05:00:00Z', '2026-12-26T04:30:00Z');
        `)
      ).rejects.toThrow();

      // Recurring without recurrence_until rejected.
      await expect(
        db.exec(`
          INSERT INTO team_calendar_events (title, start_at, end_at, recurrence, recurrence_until)
          VALUES ('Bad Recur', '2026-12-26T04:30:00Z', '2026-12-26T05:00:00Z', 'daily', NULL);
        `)
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  }, 25_000);
});

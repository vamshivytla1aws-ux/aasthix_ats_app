import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

function readRepo(rel: string) {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

describe("Careers / Public Pages reliability & security", () => {
  it("exposes all Open jobs with open_positions > 0 across /api/careers/jobs, getPublicCareersJob, and SEO feeds", () => {
    const jobsRoute = readRepo("app/api/careers/jobs/route.ts");
    const publicJobLib = readRepo("lib/careersPublicJob.ts");
    const seoLib = readRepo("lib/careersSeo.ts");
    expect(jobsRoute).not.toContain("j.created_by_user_id = $1");
    expect(jobsRoute).toContain("j.open_positions > 0");
    expect(publicJobLib).not.toContain("created_by_user_id = $2");
    expect(publicJobLib).toContain("AS company");
    expect(seoLib).not.toContain("j.created_by_user_id = $1");
    expect(seoLib).toContain("j.open_positions > 0");
  });

  it("hardens public apply: magic bytes, DB-only resume_blob, rate limit, optional salary, no overwrite", () => {
    const apply = readRepo("app/api/careers/apply/route.ts");
    expect(apply).toContain("matchesResumeMagicBytes");
    expect(apply).toContain("%PDF-");
    expect(apply).toContain("checkSlidingRateLimit");
    expect(apply).toContain("parsePositiveInt");
    expect(apply).toContain("parseOptionalSalary");
    expect(apply).toContain("resumeUrl: null");
    expect(apply).not.toContain("public\", \"uploads");
    expect(apply).not.toContain("UPDATE candidates SET");
    expect(apply).toContain("careers.application_submitted");
  });

  it("uses parsePositiveInt on public job routes and avoids unsafe decodeURIComponent on success page", () => {
    expect(readRepo("app/api/careers/job/[id]/route.ts")).toContain("parsePositiveInt");
    expect(readRepo("app/careers/job/[id]/page.tsx")).toContain("parsePositiveInt");
    const success = readRepo("app/careers/success/page.tsx");
    expect(success).not.toContain("decodeURIComponent(");
    expect(success).toContain(".slice(0, 200)");
  });

  it("fixes SingleJobCareersPage double submit_success and aligns optional salary labels", () => {
    const single = readRepo("components/careers/SingleJobCareersPage.tsx");
    expect(single).not.toContain('track("submit_success"');
    expect(single).toContain("Current salary (optional)");
    expect(single).toContain("Expected salary (optional)");
    expect(single).not.toContain('type="hidden" name="company_site"');

    const portal = readRepo("components/careers/CareersPortal.tsx");
    expect(portal).toContain("role=\"alert\"");
    expect(portal).toContain("Open shareable link");
    expect(portal).toContain("Escape");
  });

  it("keeps track/route.ts allowlist in sync with migration 0139 and verifies idempotency on PGlite", async () => {
    const trackSrc = readRepo("app/api/careers/track/route.ts");
    expect(trackSrc).toContain("checkSlidingRateLimit");
    expect(trackSrc).toContain("parsePositiveInt");
    expect(trackSrc).toContain("truncated");

    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE users (id BIGSERIAL PRIMARY KEY);
        CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, experience_requirement TEXT);
        CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, created_by_user_id BIGINT, phone TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
        CREATE TABLE applications (id BIGSERIAL PRIMARY KEY, source TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
        INSERT INTO users DEFAULT VALUES;
      `);
      await db.exec(readRepo("migrations/0037_careers_portal.sql"));
      await db.exec(readRepo("migrations/0060_careers_share_tracking.sql"));
      const mig0139 = readRepo("migrations/0139_careers_funnel_events_check.sql");
      // Double-run idempotency.
      await db.exec(mig0139);
      await db.exec(mig0139);

      const allowedEvents = [
        "view_job_list",
        "view_jd",
        "start_apply",
        "submit_success",
        "resume_file_selected",
        "apply_submit_click",
        "share_modal_open",
        "linkedin_ai_draft_requested",
        "linkedin_ai_draft_generated",
        "linkedin_ai_draft_failed",
        "linkedin_ai_preview_edited",
        "linkedin_ai_copy_and_share",
        "copy_public_link",
        "share_linkedin_click",
        "share_x_click",
        "copy_instagram_caption",
        "copy_short_caption",
        "copy_ready_post_text",
        "open_public_page",
      ];
      for (const ev of allowedEvents) {
        await db.query(
          `INSERT INTO careers_funnel_events (publisher_user_id, event_type) VALUES (1, $1)`,
          [ev]
        );
      }
      await expect(
        db.query(
          `INSERT INTO careers_funnel_events (publisher_user_id, event_type) VALUES (1, 'invalid_event_xyz')`
        )
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  }, 25_000);
});

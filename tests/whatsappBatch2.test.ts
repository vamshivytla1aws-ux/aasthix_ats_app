import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Meta WhatsApp Cloud API — Batch 2 routes & non-blocking hooks", () => {
  it("guards candidate WhatsApp API with RBAC, candidateAccessPredicate, and private, no-store", () => {
    const src = read("app/api/candidates/[id]/whatsapp/route.ts");
    expect(src).toContain('requirePermission("candidates.view")');
    expect(src).toContain('requirePermission("candidates.manage")');
    expect(src).toContain("candidateAccessPredicate");
    expect(src).toContain("parsePositiveInt");
    expect(src).toContain("private, no-store");
  });

  it("guards WhatsApp settings and test endpoints with settings.manage and never returns raw secrets", () => {
    const settings = read("app/api/settings/whatsapp/route.ts");
    expect(settings).toContain('requirePermission("settings.manage")');
    expect(settings).toContain("access_token_set: Boolean(cfg.accessToken)");
    expect(settings).toContain("app_secret_set: Boolean(cfg.appSecret)");
    expect(settings).not.toMatch(/access_token:\s*cfg\.accessToken/);
    expect(settings).not.toMatch(/app_secret:\s*cfg\.appSecret/);

    const testRoute = read("app/api/settings/whatsapp/test/route.ts");
    expect(testRoute).toContain('requirePermission("settings.manage")');
    expect(testRoute).toContain("checkSlidingRateLimit");
    expect(testRoute).toContain("private, no-store");
  });

  it("wires optional opt-in send_whatsapp hooks strictly behind === true across invite & link routes", () => {
    for (const rel of [
      "app/api/applications/[id]/send-interview-invite/route.ts",
      "app/api/ai-interviews/[id]/send/route.ts",
      "app/api/interviews/booking-links/route.ts",
    ]) {
      const src = read(rel);
      expect(src).toContain("send_whatsapp === true");
      expect(src).toContain("sendCandidateWhatsAppTemplate");
    }
  });

  it("keeps interviewReminders.mjs WhatsApp reminder gated by WHATSAPP_ENABLED and whatsapp_opt_in", () => {
    const src = read("scripts/interviewReminders.mjs");
    expect(src).toContain('WHATSAPP_ENABLED !== "true"');
    expect(src).toContain("if (!row.whatsapp_opt_in) return;");
    expect(src).toContain("interview_reminder_v1");
  });
});

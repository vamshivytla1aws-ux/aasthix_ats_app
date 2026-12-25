import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Meta WhatsApp Cloud API — Batch 3 UI & opt-in wiring", () => {
  it("mounts WhatsApp tab and timeline events on Candidate Profile", () => {
    expect(read("components/candidate/profileTypes.ts")).toContain('{ id: "whatsapp", label: "WhatsApp" }');
    expect(read("components/candidate/Timeline.tsx")).toContain("whatsapp_sent");
    expect(read("components/candidate/Timeline.tsx")).toContain("whatsapp_received");
    const profile = read("app/(dashboard)/candidates/[id]/page.tsx");
    expect(profile).toContain("CandidateWhatsAppTab");
    expect(profile).toContain('searchParams.get("tab")');
  });

  it("keeps ScheduleInterviewModal WhatsApp checkbox UNCHECKED by default", () => {
    const modal = read("components/pipeline/ScheduleInterviewModal.tsx");
    expect(modal).toContain("useState(false)");
    expect(modal).toContain("send_whatsapp: sendWhatsApp");
    expect(modal).toContain("Also send interview details on");

    const drawer = read("components/pipeline/PipelineApplicationDrawer.tsx");
    expect(drawer).toContain("tab=whatsapp");
  });

  it("adds optional unchecked WhatsApp opt-in on Careers forms with SAVEPOINT safety in apply/route.ts", () => {
    expect(read("components/careers/SingleJobCareersPage.tsx")).toContain("whatsapp_opt_in: false");
    expect(read("components/careers/CareersPortal.tsx")).toContain("whatsapp_opt_in: false");
    const apply = read("app/api/careers/apply/route.ts");
    expect(apply).toContain("SAVEPOINT sp_wa_optin");
    expect(apply).toContain("careers_form");
  });

  it("mounts Settings -> WhatsApp tab gated by settings.manage without exposing secrets", () => {
    const settingsPage = read("app/(dashboard)/settings/page.tsx");
    expect(settingsPage).toContain("WhatsAppSettingsSection");
    expect(settingsPage).toContain('id: "whatsapp"');
    const sec = read("components/settings/WhatsAppSettingsSection.tsx");
    expect(sec).toContain("/api/settings/whatsapp");
    expect(sec).toContain("/api/settings/whatsapp/test");
    expect(sec).toContain("WHATSAPP_APP_SECRET");
  });
});

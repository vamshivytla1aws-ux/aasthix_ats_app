import { createHmac } from "crypto";
import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return {
    query,
    pool: { connect: async () => ({ query, release() {} }) },
  };
});
vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn(async () => {}) }));

import {
  buildInternshipCertificateFilename,
  buildOfferMergeValues,
  buildOfferPdfFilename,
  buildSampleOfferValues,
  computeEndDateIso,
  findUnknownMergeFields,
  formatOfferCurrency,
  renderOfferTemplate,
} from "@/lib/offers/templates";
import { generateInternshipCertificatePdf, generateOfferPdf, sanitizeForPdfWinAnsi } from "@/lib/offers/pdf";
import { computeOfferBreakupTotals, formatLpaLabel } from "@/lib/offers/ctcBreakup";
import { normalizeSignaturePng } from "@/lib/offers/signatureImage";
import { PDFDocument } from "pdf-lib";
import { PNG } from "pngjs";
import { canApplyEsignStatus } from "@/lib/offers/transitions";
import { sendViaZohoSign, verifyZohoSignWebhookSignature } from "@/lib/offers/esign/zohoSign";
import { sendViaDocuSign, verifyDocuSignWebhookSignature } from "@/lib/offers/esign/docusign";
import { createOfferSigningToken, hashOfferSigningToken } from "@/lib/offers/esign";
import { POST as esignWebhookPost } from "@/app/api/webhooks/esign/[provider]/route";

describe("Offer Management & E-Signature — Batch 1", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE, full_name TEXT, role TEXT DEFAULT 'recruiter');
      CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT, phone TEXT);
      CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL, company TEXT, location TEXT, created_by_user_id BIGINT);
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT REFERENCES candidates(id),
        job_id BIGINT REFERENCES jobs(id),
        stage TEXT DEFAULT 'Selected'
      );
      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT,
        application_id BIGINT,
        type TEXT,
        message TEXT,
        status TEXT DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (user_id, application_id, type)
      );
      INSERT INTO users (email, full_name, role) VALUES ('hr@aasthix.com', 'HR Lead', 'hr');
      INSERT INTO candidates (full_name, email) VALUES ('Anchal Khandelwal', 'anchal@example.test');
      INSERT INTO jobs (title, company, location, created_by_user_id) VALUES ('SDE II', 'AASTHIX', 'Hyderabad', 1);
      INSERT INTO applications (candidate_id, job_id, stage) VALUES (1, 1, 'Selected');
    `);
    const sql = readFileSync("migrations/0141_offer_management_and_esign.sql", "utf8");
    const sqlBrand = readFileSync("migrations/0143_offer_letter_brand_and_breakup.sql", "utf8");
    const sqlIntern = readFileSync("migrations/0144_internship_offer_letters.sql", "utf8");
    // Apply twice to verify full idempotency
    await state.db.exec(sql);
    await state.db.exec(sql);
    await state.db.exec(sqlBrand);
    await state.db.exec(sqlBrand);
    await state.db.exec(sqlIntern);
    await state.db.exec(sqlIntern);
  }, 25_000);

  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await state.db?.close();
  });

  it("applies migrations 0141, 0143 & 0144 idempotently and seeds India offer templates + branding", async () => {
    const res = await state.db!.query<{ slug: string }>("SELECT slug FROM offer_templates ORDER BY slug ASC");
    expect(res.rows.map((r) => r.slug)).toEqual([
      "aasthix_official_4page",
      "aasthix_unpaid_internship",
      "contractor_agreement_in",
      "standard_full_time_in",
    ]);
    const brand = await state.db!.query<{ default_signatory_name: string }>("SELECT default_signatory_name FROM offer_brand_settings WHERE id = 1");
    expect(brand.rows[0].default_signatory_name).toBe("T KRISHNA SIMHA");
  });

  it("generates exact 2-page internship offer PDFs (unpaid & stipend) and 1-page landscape completion certificate", async () => {
    expect(buildOfferPdfFilename("Anchal Khandelwal", false, "internship")).toBe("Anchal_Khandelwal_Internship_Offer_Letter.pdf");
    expect(buildOfferPdfFilename("Anchal Khandelwal", true, "internship")).toBe("Anchal_Khandelwal_Internship_Offer_Letter_Signed.pdf");
    expect(buildInternshipCertificateFilename("Anchal Khandelwal")).toBe("Anchal_Khandelwal_Internship_Certificate.pdf");
    expect(computeEndDateIso("2027-01-01", 3)).toBe("2027-03-31");
    expect(computeEndDateIso("2027-01-01", 6)).toBe("2027-06-30");

    const unpaidPdf = await generateOfferPdf({
      offerId: 55,
      offerKind: "internship",
      durationMonths: 3,
      monthlyStipend: null,
      companyName: "AASTHIX TALENT",
      candidateName: "Anchal Khandelwal",
      designation: "Frontend Engineering Intern",
      department: "Engineering",
      workLocation: "Hyderabad / Hybrid",
      ctcAnnual: 0,
      joiningDate: "2027-01-01",
      renderedBody: "",
    });
    const unpaidDoc = await PDFDocument.load(unpaidPdf.buffer);
    expect(unpaidDoc.getPageCount()).toBe(2);

    const paidPdf = await generateOfferPdf({
      offerId: 56,
      offerKind: "internship",
      durationMonths: 6,
      monthlyStipend: 15000,
      companyName: "AASTHIX TALENT",
      candidateName: "Anchal Khandelwal",
      designation: "Backend Engineering Intern",
      department: "Engineering",
      workLocation: "Bengaluru / Hybrid",
      ctcAnnual: 0,
      joiningDate: "2027-01-01",
      renderedBody: "",
    });
    const paidDoc = await PDFDocument.load(paidPdf.buffer);
    expect(paidDoc.getPageCount()).toBe(2);
    expect(paidPdf.sha256).not.toBe(unpaidPdf.sha256);

    const cert = await generateInternshipCertificatePdf({
      offerId: 55,
      companyName: "AASTHIX TALENT",
      candidateName: "Anchal Khandelwal",
      designation: "Frontend Engineering Intern",
      department: "Engineering",
      durationMonths: 6,
      startDate: "2027-01-01",
      endDate: "2027-06-30",
      issueDate: "2027-07-01",
    });
    const certDoc = await PDFDocument.load(cert.buffer);
    expect(certDoc.getPageCount()).toBe(1);
    const { width, height } = certDoc.getPage(0).getSize();
    expect(width).toBeGreaterThan(height); // landscape A4
  });

  it("matches the exact 18 LPA AASTHIX CTC breakup and renders an exact 4-page branded PDF", async () => {
    const calc = computeOfferBreakupTotals(null, 1800000);
    expect(calc.lpaLabel).toBe("18 LPA");
    expect(formatLpaLabel(1250000)).toBe("12.5 LPA");
    expect(calc.totalAnnualIncome).toBe(1800000);
    expect(calc.totalMonthlyIncome).toBe(150000);
    expect(calc.totalAnnualDeductions).toBe(189800);
    expect(calc.totalMonthlyDeductions).toBe(15817);
    expect(calc.netMonthly).toBe(134183);
    expect(calc.netSalaryInWords.toLowerCase()).toContain("one lakh thirty four thousand one hundred eighty three");

    const pdfOut = await generateOfferPdf({
      offerId: 12,
      companyName: "AASTHIX TALENT",
      candidateName: "GHANA SYAM PITHANI",
      candidateAddress: "Bangalore\nKarnataka",
      designation: "SDE II",
      department: "Engineering & Product Development",
      workLocation: "Bangalore",
      employmentType: "Contract To Hire",
      ctcAnnual: 1800000,
      joiningDate: "2026-05-13",
      probationMonths: 6,
      noticePeriodDays: 30,
      renderedBody: "",
    });
    const parsed = await PDFDocument.load(pdfOut.buffer);
    expect(parsed.getPageCount()).toBe(4);
  });

  it("formats INR currency and renders merge fields accurately while flagging unknown keys", () => {
    expect(formatOfferCurrency(1800000, "INR")).toContain("18,00,000");
    const values = buildOfferMergeValues({
      id: 42,
      candidateName: "Anchal Khandelwal",
      designation: "SDE II",
      companyName: "AASTHIX",
      currency: "INR",
      ctcAnnual: 1800000,
      fixedPay: 1600000,
      variablePay: 200000,
      joiningBonus: 0,
      joiningDate: "2027-02-01",
      expiryDate: "2027-01-05",
      issueDate: "2026-12-26T00:00:00Z",
    });
    const rendered = renderOfferTemplate(
      "Offer {{offer_ref}} for {{candidate_name}} — {{ctc_annual}} (Bonus: {{joining_bonus}})",
      values
    );
    expect(rendered).toContain("OFF-2026-0042");
    expect(rendered).toContain("Anchal Khandelwal");
    expect(rendered).toContain("18,00,000");
    expect(rendered).toContain("Bonus: Nil");

    expect(findUnknownMergeFields("Hello {{candidate_name}} {{mystery_var}}")).toEqual(["mystery_var"]);
    expect(buildSampleOfferValues().candidate_name).toBeTruthy();
  });

  it("generates candidate-named PDF filenames and normalizes transparent signature PNGs onto pure white", () => {
    expect(buildOfferPdfFilename("Anchal Khandelwal", false)).toBe("Anchal_Khandelwal_Offer_Letter.pdf");
    expect(buildOfferPdfFilename("Anchal Khandelwal", true)).toBe("Anchal_Khandelwal_Offer_Letter_Signed.pdf");
    expect(buildOfferPdfFilename("  A. B. / Test  ", false)).toBe("A_B_Test_Offer_Letter.pdf");

    // Synthetic 60x40 transparent PNG with (0,0,0,0) black background + small blue ink stroke
    const rawPng = new PNG({ width: 60, height: 40 });
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 60; x++) {
        const idx = (y * 60 + x) * 4;
        const isInk = x >= 20 && x <= 35 && y >= 15 && y <= 20;
        rawPng.data[idx] = isInk ? 20 : 0;
        rawPng.data[idx + 1] = isInk ? 50 : 0;
        rawPng.data[idx + 2] = isInk ? 140 : 0;
        rawPng.data[idx + 3] = isInk ? 255 : 0;
      }
    }
    const normalizedBuf = normalizeSignaturePng(PNG.sync.write(rawPng));
    const parsed = PNG.sync.read(normalizedBuf);
    // Corner pixel MUST be opaque pure white (255,255,255,255) — never black!
    expect(parsed.data[0]).toBe(255);
    expect(parsed.data[1]).toBe(255);
    expect(parsed.data[2]).toBe(255);
    expect(parsed.data[3]).toBe(255);
    // Excess transparent padding MUST be cropped tightly (16px ink + 6px*2 pad = 28w, 6px ink + 6px*2 pad = 18h)
    expect(parsed.width).toBe(28);
    expect(parsed.height).toBe(18);
  });

  it("generates a valid multi-page A4 PDF with WinAnsi sanitization and signed stamp", async () => {
    expect(sanitizeForPdfWinAnsi("₹18,00,000 — “test”")).toBe('INR 18,00,000 - "test"');

    const longBody = Array.from({ length: 12 }, (_, i) => `${i + 1}. Clause\n${"Confidential employment terms and compensation details ₹18,00,000. ".repeat(8)}`).join("\n\n");
    const unsignedPdf = await generateOfferPdf({
      offerId: 7,
      companyName: "AASTHIX",
      candidateName: "Anchal Khandelwal",
      designation: "SDE II",
      workLocation: "Hyderabad",
      employmentType: "Full Time",
      currency: "INR",
      ctcAnnual: 1800000,
      joiningDate: "2027-02-01",
      expiryDate: "2027-01-05",
      renderedBody: longBody,
      signatoryName: "Vamshi Vytla",
      signatoryTitle: "Head of Talent",
    });
    expect(unsignedPdf.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(unsignedPdf.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(unsignedPdf.buffer.length).toBeGreaterThan(2000);

    const signedPdf = await generateOfferPdf({
      offerId: 7,
      companyName: "AASTHIX",
      candidateName: "Anchal Khandelwal",
      designation: "SDE II",
      currency: "INR",
      ctcAnnual: 1800000,
      renderedBody: "Dear Anchal,\n\nWelcome aboard!",
      signature: {
        signedByName: "Anchal Khandelwal",
        signedAt: "2026-12-27T10:00:00Z",
        signedIp: "103.10.20.30",
        provider: "Built-in E-Sign",
        documentSha256: unsignedPdf.sha256,
      },
    });
    expect(signedPdf.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(signedPdf.sha256).not.toBe(unsignedPdf.sha256);
  });

  it("hashes built-in tokens and guards Zoho Sign / DocuSign adapters and signatures", async () => {
    const { token, tokenHash } = createOfferSigningToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(hashOfferSigningToken(token)).toBe(tokenHash);
    expect(hashOfferSigningToken(token)).not.toBe(token);

    // Unconfigured providers fail cleanly without throwing
    const fakePdf = Buffer.from("%PDF-1.4\n");
    const unconfZoho = await sendViaZohoSign({
      offerId: 1, offerRef: "OFF-2026-0001", subject: "Offer", candidateName: "A", candidateEmail: "a@b.test", pdfBuffer: fakePdf, filename: "offer.pdf",
    });
    expect(unconfZoho.status).toBe("error");
    const unconfDs = await sendViaDocuSign({
      offerId: 1, offerRef: "OFF-2026-0001", subject: "Offer", candidateName: "A", candidateEmail: "a@b.test", pdfBuffer: fakePdf, filename: "offer.pdf",
    });
    expect(unconfDs.status).toBe("error");

    // Mocked Zoho Sign success
    vi.stubEnv("ZOHO_SIGN_CLIENT_ID", "cid");
    vi.stubEnv("ZOHO_SIGN_CLIENT_SECRET", "csec");
    vi.stubEnv("ZOHO_SIGN_REFRESH_TOKEN", "rtok");
    const zohoFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "tok-1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: { request_id: "ZS-999" } }), { status: 200 }));
    const zohoRes = await sendViaZohoSign(
      { offerId: 1, offerRef: "OFF-2026-0001", subject: "Offer", candidateName: "A", candidateEmail: "a@b.test", pdfBuffer: fakePdf, filename: "offer.pdf" },
      zohoFetch as unknown as typeof fetch
    );
    expect(zohoRes).toEqual({ provider: "zoho_sign", envelopeId: "ZS-999", status: "sent", signingUrl: null });

    // Mocked DocuSign success
    vi.stubEnv("DOCUSIGN_ACCOUNT_ID", "acc-1");
    vi.stubEnv("DOCUSIGN_ACCESS_TOKEN", "ds-tok");
    const dsFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ envelopeId: "DS-777" }), { status: 201 }));
    const dsRes = await sendViaDocuSign(
      { offerId: 1, offerRef: "OFF-2026-0001", subject: "Offer", candidateName: "A", candidateEmail: "a@b.test", pdfBuffer: fakePdf, filename: "offer.pdf" },
      dsFetch as unknown as typeof fetch
    );
    expect(dsRes).toEqual({ provider: "docusign", envelopeId: "DS-777", status: "sent", signingUrl: null });

    // HMAC verification
    const raw = '{"hello":"world"}';
    const sig = createHmac("sha256", "my-secret").update(raw, "utf8").digest("base64");
    expect(verifyZohoSignWebhookSignature(raw, sig, "my-secret")).toBe(true);
    expect(verifyZohoSignWebhookSignature(raw, sig, "wrong")).toBe(false);
    expect(verifyDocuSignWebhookSignature(raw, sig, "my-secret")).toBe(true);
    expect(verifyDocuSignWebhookSignature(raw + " ", sig, "my-secret")).toBe(false);

    // Monotonic status transitions
    expect(canApplyEsignStatus("sent", "viewed")).toBe(true);
    expect(canApplyEsignStatus("viewed", "signed")).toBe(true);
    expect(canApplyEsignStatus("signed", "viewed")).toBe(false);
    expect(canApplyEsignStatus("draft", "signed")).toBe(false);
  });

  it("verifies signed e-sign webhooks, fails closed without secret, dedupes replays, and updates offer status + alert", async () => {
    await state.db!.query(
      `INSERT INTO offers (application_id, candidate_id, job_id, designation, ctc_annual, status, esign_provider, esign_envelope_id, created_by_user_id)
       VALUES (1, 1, 1, 'SDE II', 1800000, 'sent', 'zoho_sign', 'ZS-LIVE-1', 1)`
    );

    const payload = JSON.stringify({
      requests: { request_id: "ZS-LIVE-1", request_status: "completed" },
      notifications: { operation_type: "RequestCompleted", performed_at: "evt-1", performed_by_name: "Anchal Khandelwal" },
    });

    // Fail-closed 503 when secret missing
    const noSecretRes = await esignWebhookPost(
      new Request("http://localhost/api/webhooks/esign/zoho_sign", { method: "POST", body: payload }),
      { params: { provider: "zoho_sign" } }
    );
    expect(noSecretRes.status).toBe(503);

    // 401 on invalid signature
    vi.stubEnv("ZOHO_SIGN_WEBHOOK_SECRET", "zoho-sec-123");
    const badSigRes = await esignWebhookPost(
      new Request("http://localhost/api/webhooks/esign/zoho_sign", {
        method: "POST",
        headers: { "x-zs-webhook-signature": "invalid" },
        body: payload,
      }),
      { params: { provider: "zoho_sign" } }
    );
    expect(badSigRes.status).toBe(401);

    // 200 on valid signature -> transitions to signed + creates alert
    const goodSig = createHmac("sha256", "zoho-sec-123").update(payload, "utf8").digest("base64");
    const okRes = await esignWebhookPost(
      new Request("http://localhost/api/webhooks/esign/zoho_sign", {
        method: "POST",
        headers: { "x-zs-webhook-signature": goodSig },
        body: payload,
      }),
      { params: { provider: "zoho_sign" } }
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ ok: true, matched: true, status: "signed" });

    const offerRow = (await state.db!.query<{ status: string; signed_by_name: string }>(
      "SELECT status, signed_by_name FROM offers WHERE esign_envelope_id = 'ZS-LIVE-1'"
    )).rows[0];
    expect(offerRow).toMatchObject({ status: "signed", signed_by_name: "Anchal Khandelwal" });

    const alertCount = (await state.db!.query("SELECT 1 FROM alerts WHERE type = 'offer_signed'")).rowCount;
    expect(alertCount).toBe(1);

    // Replay returns duplicate: true
    const replayRes = await esignWebhookPost(
      new Request("http://localhost/api/webhooks/esign/zoho_sign", {
        method: "POST",
        headers: { "x-zs-webhook-signature": goodSig },
        body: payload,
      }),
      { params: { provider: "zoho_sign" } }
    );
    expect(await replayRes.json()).toMatchObject({ ok: true, duplicate: true });
  });
});

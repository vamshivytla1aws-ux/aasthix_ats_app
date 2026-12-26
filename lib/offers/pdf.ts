import { createHash } from "crypto";
import { readFile } from "fs/promises";
import path from "path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { computeEndDateIso, formatOfferReference } from "@/lib/offers/templates";
import { computeOfferBreakupTotals, formatIndianWhole, type OfferCtcBreakup } from "@/lib/offers/ctcBreakup";
import { DEFAULT_OFFER_BRAND, isValidJpegSignature, isValidPngSignature, type OfferBrandSettings } from "@/lib/offers/branding";
import { normalizeSignaturePng } from "@/lib/offers/signatureImage";

export type OfferPdfInput = {
  offerId: number | string;
  offerKind?: "employment" | "internship";
  durationMonths?: number | null;
  endDate?: string | null;
  monthlyStipend?: number | string | null;
  companyName: string;
  candidateName: string;
  candidateEmail?: string | null;
  candidateAddress?: string | null;
  designation: string;
  department?: string | null;
  workLocation?: string | null;
  employmentType?: string | null;
  currency?: string | null;
  ctcAnnual: number | string;
  fixedPay?: number | string | null;
  variablePay?: number | string | null;
  joiningBonus?: number | string | null;
  probationMonths?: number | null;
  noticePeriodDays?: number | null;
  joiningDate?: string | null;
  expiryDate?: string | null;
  issueDate?: string | Date | null;
  renderedBody: string;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  ctcBreakup?: Partial<OfferCtcBreakup> | Record<string, unknown> | null;
  branding?: Partial<OfferBrandSettings> | null;
  signature?: {
    signedByName: string;
    signedAt: string | Date;
    signedIp?: string | null;
    provider?: string | null;
    documentSha256?: string | null;
  } | null;
};

export function sanitizeForPdfWinAnsi(input: string | null | undefined): string {
  return String(input ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/₹/g, "INR ")
    .replace(/€/g, "EUR ")
    .replace(/£/g, "GBP ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF]/g, "");
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = sanitizeForPdfWinAnsi(text);
  const out: string[] = [];
  for (const para of safe.split("\n")) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    const words = para.split(/\s+/);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        line = candidate;
      } else {
        if (line) out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function fitContain(img: PDFImage, maxW: number, maxH: number) {
  const ratio = Math.min(maxW / img.width, maxH / img.height);
  return { width: Math.max(1, img.width * ratio), height: Math.max(1, img.height * ratio) };
}

/** Always embeds the user's exact original AASTHIX logo asset unchanged. */
async function tryEmbedLogo(pdf: PDFDocument): Promise<PDFImage | null> {
  const candidates = [
    path.join(process.cwd(), "public", "assets", "aasthix-invoice-logo.png"),
    path.join(process.cwd(), "public", "aasthix-brand.png"),
  ];
  for (const filePath of candidates) {
    try {
      const bytes = await readFile(filePath);
      if (isValidPngSignature(bytes)) return await pdf.embedPng(bytes);
      if (isValidJpegSignature(bytes)) return await pdf.embedJpg(bytes);
    } catch {
      // try next candidate
    }
  }
  return null;
}

/** Normalizes transparent signature PNGs onto pure white so pdf-lib never draws a black box. */
async function tryEmbedSignatureBlob(pdf: PDFDocument, blob?: Buffer | null): Promise<PDFImage | null> {
  if (!blob || blob.length < 16) return null;
  try {
    if (isValidPngSignature(blob)) {
      const cleanPng = normalizeSignaturePng(blob);
      return await pdf.embedPng(cleanPng);
    }
    if (isValidJpegSignature(blob)) {
      return await pdf.embedJpg(blob);
    }
  } catch {
    return null;
  }
  return null;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function formatLongDate(value: string | Date | null | undefined): string {
  if (!value) return "To be mutually agreed";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return sanitizeForPdfWinAnsi(String(value));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(d);
}

/**
 * Generates the minimalist executive 4-page AASTHIX TALENT Offer Letter PDF
 * (preserving the exact original AASTHIX logo asset unchanged):
 * - Page 1: Executive letterhead, Offer of Employment, borderless Key Employment Terms, BGV/3-day validity, pure-white signatory
 * - Page 2: Annexure A — Terms & Conditions (Clauses 1–7)
 * - Page 3: Annexure A (Clauses 8–10) + Annexure B — Compensation summary
 * - Page 4: Financial-statement CTC Breakup (horizontal hairline rules only) + Acknowledgement & Acceptance
 */
export async function generateOfferPdf(input: OfferPdfInput): Promise<{ buffer: Buffer; sha256: string }> {
  if (input.offerKind === "internship") {
    return generateInternshipOfferPdf(input);
  }
  const pdf = await PDFDocument.create();
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const logoImg = await tryEmbedLogo(pdf);
  const sigImg = await tryEmbedSignatureBlob(pdf, input.branding?.signature_image_blob ?? null);

  const brand: OfferBrandSettings = {
    ...DEFAULT_OFFER_BRAND,
    ...(input.branding || {}),
    company_name: input.branding?.company_name || input.companyName || DEFAULT_OFFER_BRAND.company_name,
  };

  const PAGE_W = 595.28; // A4
  const PAGE_H = 841.89;
  const MARGIN_X = 58;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;

  // Minimalist executive palette (zero dusty maroon, zero loud cyan blocks)
  const INK = rgb(0.08, 0.11, 0.16); // #141C29
  const BODY = rgb(0.18, 0.22, 0.28); // #2E3847
  const MUTED = rgb(0.41, 0.45, 0.52); // #697385
  const RULE_DARK = rgb(0.12, 0.16, 0.23); // #1E293B
  const RULE_LIGHT = rgb(0.84, 0.87, 0.91); // #D6DEE8
  const TINT = rgb(0.97, 0.98, 0.99); // #F7F9FC
  const TEAL = rgb(0.06, 0.46, 0.43); // #0F766E (verified e-sign accent)

  const drawChrome = (page: PDFPage, pageNum: number, totalPages: number) => {
    const topY = PAGE_H - 36;
    if (logoImg) {
      const sz = fitContain(logoImg, 44, 38);
      page.drawImage(logoImg, { x: MARGIN_X, y: topY - sz.height, width: sz.width, height: sz.height });
    }
    const textX = logoImg ? MARGIN_X + 54 : MARGIN_X;
    page.drawText(sanitizeForPdfWinAnsi(brand.company_name).toUpperCase(), {
      x: textX,
      y: topY - 17,
      size: 13.5,
      font: fontBold,
      color: INK,
    });
    page.drawText(sanitizeForPdfWinAnsi(brand.tagline).toUpperCase(), {
      x: textX,
      y: topY - 29,
      size: 6.7,
      font: fontRegular,
      color: MUTED,
    });

    const contactLine = [brand.phone, brand.email, brand.website].filter(Boolean).join("  |  ");
    const safeContact = sanitizeForPdfWinAnsi(contactLine);
    page.drawText(safeContact, {
      x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(safeContact, 7.6),
      y: topY - 21,
      size: 7.6,
      font: fontRegular,
      color: MUTED,
    });

    // Single razor-thin hairline header rule
    page.drawLine({
      start: { x: MARGIN_X, y: PAGE_H - 86 },
      end: { x: PAGE_W - MARGIN_X, y: PAGE_H - 86 },
      thickness: 0.75,
      color: RULE_DARK,
    });

    // Quiet minimalist footer
    page.drawLine({
      start: { x: MARGIN_X, y: 58 },
      end: { x: PAGE_W - MARGIN_X, y: 58 },
      thickness: 0.5,
      color: RULE_LIGHT,
    });
    const shortAddr = sanitizeForPdfWinAnsi(
      `${brand.address_line_1} ${brand.address_line_2}`.replace(/\s+/g, " ").trim()
    );
    const addrText = shortAddr.length > 102 ? `${brand.address_line_1}` : shortAddr;
    page.drawText(addrText, {
      x: MARGIN_X,
      y: 42,
      size: 7.0,
      font: fontRegular,
      color: MUTED,
    });
    if (shortAddr.length > 102 && brand.address_line_2) {
      page.drawText(sanitizeForPdfWinAnsi(brand.address_line_2), {
        x: MARGIN_X,
        y: 32,
        size: 7.0,
        font: fontRegular,
        color: MUTED,
      });
    }
    const pgLabel = `Page ${pageNum} of ${totalPages}`;
    page.drawText(pgLabel, {
      x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(pgLabel, 7.4),
      y: 42,
      size: 7.4,
      font: fontRegular,
      color: MUTED,
    });
  };

  const drawParagraph = (
    page: PDFPage,
    text: string,
    y: number,
    font: PDFFont,
    size: number,
    lineH: number,
    color = BODY
  ) => {
    const lines = wrapText(text, font, size, CONTENT_W);
    for (const line of lines) {
      if (line === "") {
        y -= lineH * 0.55;
        continue;
      }
      page.drawText(line, { x: MARGIN_X, y, size, font, color });
      y -= lineH;
    }
    return y;
  };

  /** Borderless horizontal-hairline key/value table (zero vertical lines, zero outer box). */
  const drawHairlineKvTable = (
    page: PDFPage,
    startY: number,
    rows: Array<[string, string]>,
    labelWidthRatio = 0.36,
    rowH = 22,
    boldValueIndex = -1
  ) => {
    const valueX = MARGIN_X + CONTENT_W * labelWidthRatio;
    let y = startY;
    page.drawLine({
      start: { x: MARGIN_X, y },
      end: { x: PAGE_W - MARGIN_X, y },
      thickness: 0.75,
      color: RULE_DARK,
    });
    rows.forEach(([label, value], idx) => {
      const midY = y - rowH / 2 - 3;
      page.drawText(sanitizeForPdfWinAnsi(label), {
        x: MARGIN_X,
        y: midY,
        size: 9.2,
        font: fontRegular,
        color: MUTED,
      });
      page.drawText(sanitizeForPdfWinAnsi(value), {
        x: valueX,
        y: midY,
        size: 9.4,
        font: idx === boldValueIndex ? fontBold : fontRegular,
        color: INK,
      });
      y -= rowH;
      page.drawLine({
        start: { x: MARGIN_X, y },
        end: { x: PAGE_W - MARGIN_X, y },
        thickness: idx === rows.length - 1 ? 0.75 : 0.4,
        color: idx === rows.length - 1 ? RULE_DARK : RULE_LIGHT,
      });
    });
    return y;
  };

  const offerRef = formatOfferReference(input.offerId, input.issueDate);
  const empType = input.employmentType || "Contract To Hire";
  const location = input.workLocation || "Bangalore";
  const dept = input.department || "Engineering & Product Development";
  const probationMonths = input.probationMonths ?? 6;
  const noticeDays = input.noticePeriodDays ?? 30;
  const issueStr = formatLongDate(input.issueDate || new Date());
  const dojStr = formatLongDate(input.joiningDate);
  const expiryStr = input.expiryDate ? formatLongDate(input.expiryDate) : null;
  const breakup = computeOfferBreakupTotals(input.ctcBreakup, input.ctcAnnual);
  const sigName = input.signatoryName || brand.default_signatory_name;
  const sigTitle = input.signatoryTitle || brand.default_signatory_title;
  const firstName = String(input.candidateName || "Candidate").trim().split(/\s+/)[0] || "Candidate";

  // =========================================================================
  // PAGE 1 — OFFER OF EMPLOYMENT
  // =========================================================================
  const p1 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p1, 1, 4);

  let y = PAGE_H - 114;
  p1.drawText(issueStr, {
    x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(issueStr, 8.8),
    y,
    size: 8.8,
    font: fontRegular,
    color: MUTED,
  });
  p1.drawText(`Ref: ${offerRef}`, {
    x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(`Ref: ${offerRef}`, 8.4),
    y: y - 13,
    size: 8.4,
    font: fontRegular,
    color: MUTED,
  });

  // Recipient block
  p1.drawText("To,", { x: MARGIN_X, y: y - 14, size: 9.5, font: fontRegular, color: MUTED });
  y -= 30;
  p1.drawText(sanitizeForPdfWinAnsi(input.candidateName), { x: MARGIN_X, y, size: 10.2, font: fontBold, color: INK });
  y -= 14;
  const addrLines = String(input.candidateAddress || location)
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3);
  for (const line of addrLines) {
    p1.drawText(sanitizeForPdfWinAnsi(line), { x: MARGIN_X, y, size: 9.4, font: fontRegular, color: BODY });
    y -= 13;
  }

  // Formal Title Block
  y -= 26;
  p1.drawText("OFFER OF EMPLOYMENT", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p1.drawText(sanitizeForPdfWinAnsi(input.designation), { x: MARGIN_X, y, size: 14.5, font: fontBold, color: INK });

  // Salutation & Intro
  y -= 28;
  p1.drawText(sanitizeForPdfWinAnsi(`Dear ${firstName},`), { x: MARGIN_X, y, size: 9.8, font: fontRegular, color: INK });
  y -= 19;

  y = drawParagraph(
    p1,
    `We are pleased to offer you employment with Aasthix Talent in the position of ${input.designation} subject to the terms and conditions set out in this letter and the attached annexures.`,
    y,
    fontRegular,
    9.5,
    14.5
  );
  y -= 9;
  y = drawParagraph(
    p1,
    "We believe your technical expertise and problem-solving abilities will be a valuable addition to the client's engineering team and will contribute significantly to the organization's business and technology goals.",
    y,
    fontRegular,
    9.5,
    14.5
  );

  // Borderless Key Employment Terms
  y -= 22;
  p1.drawText("KEY EMPLOYMENT TERMS", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 10;
  const termRows: Array<[string, string]> = [
    ["Designation", input.designation],
    ["Department", dept],
    ["Work Location", location],
    ["Date of Joining", dojStr],
    ["Employment Type", empType],
    ...(expiryStr ? [["Offer Valid Until", expiryStr] as [string, string]] : []),
  ];
  y = drawHairlineKvTable(p1, y, termRows, 0.36, 22);

  // Compliance paragraphs (exact original wording preserved)
  y -= 22;
  y = drawParagraph(
    p1,
    "This offer is subject to your acceptance of this letter, satisfactory submission and verification of the required documents, successful completion of background or reference checks where applicable, and compliance with company policies in force from time to time.",
    y,
    fontRegular,
    9.3,
    14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "Your detailed terms and conditions of employment are provided in Annexure A. Compensation and benefits are outlined in Annexure B. These annexures form an integral part of this offer letter.",
    y,
    fontRegular,
    9.3,
    14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "Please note that your appointment with us is subject to getting the receipt of a satisfactory response from the background verification check. Furthermore, the said appointment letter is valid only within 3 days from signing otherwise this offer becomes null and void.",
    y,
    fontRegular,
    9.3,
    14
  );

  // Clean classic signatory block (pure-white signature background — zero black box!)
  y = Math.max(120, y - 30);
  p1.drawText("Sincerely,", { x: MARGIN_X, y, size: 9.5, font: fontRegular, color: BODY });
  y -= 13;
  p1.drawText(sanitizeForPdfWinAnsi(`For ${brand.company_name}`), { x: MARGIN_X, y, size: 9.4, font: fontBold, color: INK });

  if (sigImg) {
    const sSz = fitContain(sigImg, 132, 42);
    p1.drawImage(sigImg, { x: MARGIN_X, y: y - sSz.height - 6, width: sSz.width, height: sSz.height });
    y -= sSz.height + 12;
  } else {
    y -= 38;
  }

  p1.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: MARGIN_X + 160, y },
    thickness: 0.5,
    color: RULE_LIGHT,
  });
  y -= 13;
  p1.drawText(sanitizeForPdfWinAnsi(sigName), { x: MARGIN_X, y, size: 9.5, font: fontBold, color: INK });
  y -= 12;
  p1.drawText(sanitizeForPdfWinAnsi(sigTitle), { x: MARGIN_X, y, size: 8.6, font: fontRegular, color: MUTED });

  // =========================================================================
  // PAGE 2 — ANNEXURE A (CLAUSES 1–7)
  // =========================================================================
  const p2 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p2, 2, 4);
  y = PAGE_H - 118;

  p2.drawText("ANNEXURE A", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p2.drawText("Terms and Conditions of Employment", { x: MARGIN_X, y, size: 13.5, font: fontBold, color: INK });
  y -= 14;
  p2.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: 0.5, color: RULE_LIGHT });
  y -= 22;

  const clausesPage2: Array<[string, string]> = [
    [
      "1. Employment Type and Probation",
      `You will be employed on a ${empType.toLowerCase()} basis. Your employment will be subject to a probation period of ${probationMonths} months from your date of joining, which may be extended at the company's discretion based on business needs, conduct, or performance. Upon satisfactory completion of probation, your employment may be confirmed in writing subject to company policy.`,
    ],
    [
      "2. Duties and Reporting",
      "You shall faithfully discharge the responsibilities assigned to you in your role and comply with lawful and reasonable instructions issued by your reporting manager or authorized representatives of the company.",
    ],
    [
      "3. Work Location and Transfer",
      `Your base location will be ${location}. However, depending on business requirements, you may be required to travel, support other business units, or work from another office or project location.`,
    ],
    [
      "4. Working Hours, Attendance and Leave",
      "Your working hours, weekly offs, attendance requirements, public holidays, and leave entitlements shall be governed by applicable law and the company's leave and attendance policies in force from time to time.",
    ],
    [
      "5. Compensation, Benefits and Deductions",
      "Your compensation is detailed in Annexure B. All compensation is subject to applicable statutory deductions, tax withholdings, and payroll practices. Employee benefits, including insurance or other schemes where applicable, shall be administered in accordance with company policy.",
    ],
    [
      "6. Background Verification and Documentation",
      "This offer and your continued employment are contingent upon the accuracy of the information provided by you and the successful completion of document, education, identity, address, employment, and background verification checks where applicable. Any material misrepresentation or suppression of facts may result in withdrawal of this offer or termination of employment.",
    ],
    [
      "7. Conduct, Policy Compliance and Outside Engagements",
      "You will be required to comply with the company's code of conduct, information security, data privacy, anti-harassment, and other workplace policies. You shall not engage in any outside employment, consultancy, or business activity that creates a conflict of interest without prior written approval from the company.",
    ],
  ];

  for (const [heading, body] of clausesPage2) {
    p2.drawText(sanitizeForPdfWinAnsi(heading), { x: MARGIN_X, y, size: 9.8, font: fontBold, color: INK });
    y -= 15;
    y = drawParagraph(p2, body, y, fontRegular, 9.3, 14.3);
    y -= 14;
  }

  // =========================================================================
  // PAGE 3 — ANNEXURE A (CLAUSES 8–10) + ANNEXURE B (COMPENSATION)
  // =========================================================================
  const p3 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p3, 3, 4);
  y = PAGE_H - 118;

  const clausesPage3: Array<[string, string]> = [
    [
      "8. Notice Period and Separation",
      `Either party may terminate the employment relationship by providing ${noticeDays} days' written notice or salary in lieu thereof, subject to applicable law, policy, and satisfactory completion of transition responsibilities. The company reserves the right to relieve you earlier or require you not to attend work during the notice period in accordance with policy.\n\nHowever, the company may terminate employment immediately without notice or pay for any form of misconduct. This includes failing to perform duties, disobeying directions, or violating company policies and NDAs. Legal issues, such as criminal convictions, fraud, or submitting false documents, are also grounds for dismissal. Additionally, any behavior that damages the company's reputation or interests justifies immediate termination. Essentially, any material breach of contract or labor law allows the company to end the relationship instantly.`,
    ],
    [
      "9. Company Property and Records",
      "All records, documents, data, devices, access credentials, and other company property issued to you or accessed by you during employment shall remain the property of the company and must be returned immediately upon request or separation from employment.",
    ],
    [
      "10. Policy Changes and Governing Framework",
      "Your employment will be governed by the rules, regulations, policies, and practices of the company as amended from time to time. The company may revise such policies in line with business, legal, or operational requirements.",
    ],
  ];

  for (const [heading, body] of clausesPage3) {
    p3.drawText(sanitizeForPdfWinAnsi(heading), { x: MARGIN_X, y, size: 9.8, font: fontBold, color: INK });
    y -= 15;
    y = drawParagraph(p3, body, y, fontRegular, 9.3, 14.3);
    y -= 16;
  }

  y -= 18;
  p3.drawText("ANNEXURE B", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p3.drawText("Compensation Summary", { x: MARGIN_X, y, size: 13.0, font: fontBold, color: INK });
  y -= 16;

  drawHairlineKvTable(
    p3,
    y,
    [
      ["Employee Name", String(input.candidateName || "").toUpperCase()],
      ["Designation", input.designation],
      ["Annual Cost to Company (CTC)", `INR ${formatIndianWhole(breakup.totalAnnualIncome)} p.a. (${breakup.lpaLabel})`],
      ["Date of Joining", dojStr],
    ],
    0.4,
    25,
    2
  );

  // =========================================================================
  // PAGE 4 — FINANCIAL-STATEMENT CTC BREAKUP + ACKNOWLEDGEMENT & ACCEPTANCE
  // =========================================================================
  const p4 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p4, 4, 4);
  y = PAGE_H - 118;

  p4.drawText("ANNEXURE B  ·  COMPENSATION STRUCTURE", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p4.drawText("Annual Cost to Company (CTC) Breakup", { x: MARGIN_X, y, size: 13.0, font: fontBold, color: INK });
  const ctcBadge = `CTC: INR ${formatIndianWhole(breakup.totalAnnualIncome)} p.a. (${breakup.lpaLabel})`;
  p4.drawText(ctcBadge, {
    x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(ctcBadge, 8.8),
    y: y + 1,
    size: 8.8,
    font: fontRegular,
    color: MUTED,
  });
  y -= 24;

  // Clean horizontal-ruled financial statement table (ZERO vertical lines, ZERO dusty maroon!)
  const colAnnRight = PAGE_W - MARGIN_X - 94;
  const colMonRight = PAGE_W - MARGIN_X;
  const rowH = 20;

  const drawFinHeader = (title: string, cy: number) => {
    p4.drawText(title, { x: MARGIN_X, y: cy, size: 8.0, font: fontBold, color: MUTED });
    const aLbl = "Annual (INR)";
    const mLbl = "Monthly (INR)";
    p4.drawText(aLbl, { x: colAnnRight - fontBold.widthOfTextAtSize(aLbl, 8.0), y: cy, size: 8.0, font: fontBold, color: MUTED });
    p4.drawText(mLbl, { x: colMonRight - fontBold.widthOfTextAtSize(mLbl, 8.0), y: cy, size: 8.0, font: fontBold, color: MUTED });
    p4.drawLine({ start: { x: MARGIN_X, y: cy - 6 }, end: { x: PAGE_W - MARGIN_X, y: cy - 6 }, thickness: 0.75, color: RULE_DARK });
    return cy - 22;
  };

  const drawFinRow = (label: string, ann: number | null, mon: number | null, cy: number, opts?: { bold?: boolean; tint?: boolean; topRule?: boolean; bottomRule?: "light" | "dark" | "double" }) => {
    if (opts?.tint) {
      p4.drawRectangle({ x: MARGIN_X, y: cy - 6, width: CONTENT_W, height: rowH, color: TINT });
    }
    if (opts?.topRule) {
      p4.drawLine({ start: { x: MARGIN_X, y: cy + rowH - 6 }, end: { x: PAGE_W - MARGIN_X, y: cy + rowH - 6 }, thickness: 0.6, color: RULE_DARK });
    }
    const f = opts?.bold ? fontBold : fontRegular;
    const sz = 9.2;
    p4.drawText(sanitizeForPdfWinAnsi(label), { x: MARGIN_X, y: cy, size: sz, font: f, color: opts?.bold ? INK : BODY });
    const annTxt = ann != null ? formatIndianWhole(ann) : "";
    const monTxt = mon != null ? formatIndianWhole(mon) : "";
    if (annTxt) {
      p4.drawText(annTxt, { x: colAnnRight - f.widthOfTextAtSize(annTxt, sz), y: cy, size: sz, font: f, color: INK });
    }
    if (monTxt) {
      p4.drawText(monTxt, { x: colMonRight - f.widthOfTextAtSize(monTxt, sz), y: cy, size: sz, font: f, color: INK });
    }
    const ruleY = cy - 6;
    if (opts?.bottomRule === "double") {
      p4.drawLine({ start: { x: MARGIN_X, y: ruleY }, end: { x: PAGE_W - MARGIN_X, y: ruleY }, thickness: 0.75, color: RULE_DARK });
      p4.drawLine({ start: { x: MARGIN_X, y: ruleY - 2.5 }, end: { x: PAGE_W - MARGIN_X, y: ruleY - 2.5 }, thickness: 0.75, color: RULE_DARK });
    } else if (opts?.bottomRule === "dark") {
      p4.drawLine({ start: { x: MARGIN_X, y: ruleY }, end: { x: PAGE_W - MARGIN_X, y: ruleY }, thickness: 0.75, color: RULE_DARK });
    } else {
      p4.drawLine({ start: { x: MARGIN_X, y: ruleY }, end: { x: PAGE_W - MARGIN_X, y: ruleY }, thickness: 0.4, color: RULE_LIGHT });
    }
    return cy - rowH;
  };

  // Section A — Earnings
  y = drawFinHeader("A. FIXED & ALLOWANCE EARNINGS", y);
  for (const row of breakup.incomeRows) {
    y = drawFinRow(row.label, row.annual, row.monthly, y);
  }
  y = drawFinRow("Total Cost to Company (Gross)", breakup.totalAnnualIncome, breakup.totalMonthlyIncome, y, {
    bold: true,
    tint: true,
    bottomRule: "dark",
  });

  y -= 18;

  // Section B — Deductions
  y = drawFinHeader("B. STATUTORY & ESTIMATED DEDUCTIONS", y);
  for (const row of breakup.deductionRows) {
    y = drawFinRow(row.label, row.annual, row.monthly, y);
  }
  y = drawFinRow("Total Deductions", breakup.totalAnnualDeductions, breakup.totalMonthlyDeductions, y, {
    bold: true,
    tint: true,
    bottomRule: "dark",
  });

  // Understated executive Net Monthly Take-Home row (double underline)
  y -= 14;
  p4.drawRectangle({ x: MARGIN_X, y: y - 16, width: CONTENT_W, height: 34, color: TINT });
  p4.drawLine({ start: { x: MARGIN_X, y: y + 18 }, end: { x: PAGE_W - MARGIN_X, y: y + 18 }, thickness: 0.75, color: RULE_DARK });
  p4.drawText("Estimated Net Monthly Take-Home", { x: MARGIN_X + 2, y: y + 1, size: 10.2, font: fontBold, color: INK });
  const netTxt = `INR ${formatIndianWhole(breakup.netMonthly)}`;
  p4.drawText(netTxt, { x: colMonRight - fontBold.widthOfTextAtSize(netTxt, 11.2), y: y + 1, size: 11.2, font: fontBold, color: INK });
  const words = sanitizeForPdfWinAnsi(`In words: ${breakup.netSalaryInWords}`);
  p4.drawText(words, { x: MARGIN_X + 2, y: y - 11, size: 7.6, font: fontItalic, color: MUTED });
  p4.drawLine({ start: { x: MARGIN_X, y: y - 16 }, end: { x: PAGE_W - MARGIN_X, y: y - 16 }, thickness: 0.75, color: RULE_DARK });
  p4.drawLine({ start: { x: MARGIN_X, y: y - 18.5 }, end: { x: PAGE_W - MARGIN_X, y: y - 18.5 }, thickness: 0.75, color: RULE_DARK });

  // Acknowledgement and Acceptance (baseline signature grid)
  y -= 56;
  p4.drawText("ACKNOWLEDGEMENT & ACCEPTANCE", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 8;
  p4.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: 0.75, color: RULE_DARK });
  y -= 20;

  y = drawParagraph(
    p4,
    `I, ${input.candidateName}, have read and understood the terms and conditions of employment set out in this offer letter and the attached annexures, and I accept the offer of employment with Aasthix Talent.`,
    y,
    fontRegular,
    9.4,
    14.5
  );
  y -= 36;

  const colGap = 44;
  const colW = (CONTENT_W - colGap) / 2;
  const rightColX = MARGIN_X + colW + colGap;

  const drawSignLine = (x: number, ly: number, label: string, value?: string | null, accent = false) => {
    if (value) {
      p4.drawText(sanitizeForPdfWinAnsi(value), {
        x,
        y: ly + 6,
        size: 9.2,
        font: accent ? fontBold : fontRegular,
        color: accent ? TEAL : INK,
      });
    }
    p4.drawLine({ start: { x, y: ly }, end: { x: x + colW, y: ly }, thickness: 0.6, color: RULE_DARK });
    p4.drawText(label, { x, y: ly - 11, size: 7.8, font: fontRegular, color: MUTED });
  };

  const placeVal = input.signature?.signedIp ? `${location} (IP: ${input.signature.signedIp})` : null;
  const dateVal = input.signature?.signedAt ? formatLongDate(input.signature.signedAt) : null;
  const sigText = input.signature
    ? `Electronically signed via ${input.signature.provider || "Aasthix E-Sign"}`
    : null;

  drawSignLine(MARGIN_X, y, "Candidate Signature", sigText, Boolean(input.signature));
  drawSignLine(rightColX, y, "Date", dateVal);
  y -= 52;
  drawSignLine(MARGIN_X, y, "Full Legal Name", input.signature?.signedByName || null);
  drawSignLine(rightColX, y, "Place", placeVal);

  if (input.signature?.documentSha256) {
    y -= 36;
    p4.drawText(`Verified Document SHA-256: ${input.signature.documentSha256}`, {
      x: MARGIN_X,
      y,
      size: 6.8,
      font: fontRegular,
      color: MUTED,
    });
  }

  const bytes = await pdf.save();
  const buffer = Buffer.from(bytes);
  return { buffer, sha256: sha256Hex(buffer) };
}

/**
 * Generates a minimalist executive 2-page AASTHIX TALENT Internship Offer Letter PDF
 * (preserving the exact original AASTHIX logo and pure-white signature fix):
 * - Page 1: Executive letterhead, Internship Offer Letter, Key Internship Terms, Unpaid (or optional Stipend), Director signature
 * - Page 2: Annexure A (global-standard internship clauses 1–7) + Acknowledgement & Acceptance signature grid
 */
export async function generateInternshipOfferPdf(input: OfferPdfInput): Promise<{ buffer: Buffer; sha256: string }> {
  const pdf = await PDFDocument.create();
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logoImg = await tryEmbedLogo(pdf);
  const sigImg = await tryEmbedSignatureBlob(pdf, input.branding?.signature_image_blob ?? null);

  const brand: OfferBrandSettings = {
    ...DEFAULT_OFFER_BRAND,
    ...(input.branding || {}),
    company_name: input.branding?.company_name || input.companyName || DEFAULT_OFFER_BRAND.company_name,
  };

  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN_X = 58;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;

  const INK = rgb(0.08, 0.11, 0.16);
  const BODY = rgb(0.18, 0.22, 0.28);
  const MUTED = rgb(0.41, 0.45, 0.52);
  const RULE_DARK = rgb(0.12, 0.16, 0.23);
  const RULE_LIGHT = rgb(0.84, 0.87, 0.91);
  const TEAL = rgb(0.06, 0.46, 0.43);

  const drawChrome = (page: PDFPage, pageNum: number, totalPages: number) => {
    const topY = PAGE_H - 36;
    if (logoImg) {
      const sz = fitContain(logoImg, 44, 38);
      page.drawImage(logoImg, { x: MARGIN_X, y: topY - sz.height, width: sz.width, height: sz.height });
    }
    const textX = logoImg ? MARGIN_X + 54 : MARGIN_X;
    page.drawText(sanitizeForPdfWinAnsi(brand.company_name).toUpperCase(), {
      x: textX,
      y: topY - 17,
      size: 13.5,
      font: fontBold,
      color: INK,
    });
    page.drawText(sanitizeForPdfWinAnsi(brand.tagline).toUpperCase(), {
      x: textX,
      y: topY - 29,
      size: 6.7,
      font: fontRegular,
      color: MUTED,
    });
    const safeContact = sanitizeForPdfWinAnsi([brand.phone, brand.email, brand.website].filter(Boolean).join("  |  "));
    page.drawText(safeContact, {
      x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(safeContact, 7.6),
      y: topY - 21,
      size: 7.6,
      font: fontRegular,
      color: MUTED,
    });
    page.drawLine({ start: { x: MARGIN_X, y: PAGE_H - 86 }, end: { x: PAGE_W - MARGIN_X, y: PAGE_H - 86 }, thickness: 0.75, color: RULE_DARK });

    page.drawLine({ start: { x: MARGIN_X, y: 58 }, end: { x: PAGE_W - MARGIN_X, y: 58 }, thickness: 0.5, color: RULE_LIGHT });
    const shortAddr = sanitizeForPdfWinAnsi(`${brand.address_line_1} ${brand.address_line_2}`.replace(/\s+/g, " ").trim());
    page.drawText(shortAddr.length > 102 ? sanitizeForPdfWinAnsi(brand.address_line_1) : shortAddr, { x: MARGIN_X, y: 42, size: 7.0, font: fontRegular, color: MUTED });
    if (shortAddr.length > 102 && brand.address_line_2) {
      page.drawText(sanitizeForPdfWinAnsi(brand.address_line_2), { x: MARGIN_X, y: 32, size: 7.0, font: fontRegular, color: MUTED });
    }
    const pgLabel = `Page ${pageNum} of ${totalPages}`;
    page.drawText(pgLabel, { x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(pgLabel, 7.4), y: 42, size: 7.4, font: fontRegular, color: MUTED });
  };

  const drawParagraph = (page: PDFPage, text: string, y: number, font: PDFFont, size: number, lineH: number, color = BODY) => {
    for (const line of wrapText(text, font, size, CONTENT_W)) {
      if (line === "") { y -= lineH * 0.5; continue; }
      page.drawText(line, { x: MARGIN_X, y, size, font, color });
      y -= lineH;
    }
    return y;
  };

  const durationMonths = Math.max(1, Math.min(24, Number(input.durationMonths || 6)));
  const durationLabel = `${durationMonths} ${durationMonths === 1 ? "Month" : "Months"}`;
  const startDateIso = input.joiningDate || null;
  const computedEndIso = input.endDate || computeEndDateIso(startDateIso, durationMonths);
  const startStr = formatLongDate(startDateIso);
  const endStr = formatLongDate(computedEndIso);
  const issueStr = formatLongDate(input.issueDate || new Date());
  const expiryStr = input.expiryDate ? formatLongDate(input.expiryDate) : null;
  const location = input.workLocation || "Bangalore / Hybrid";
  const dept = input.department || "Engineering & Product Development";
  const stipendNum = Number(input.monthlyStipend || 0);
  const isPaid = Number.isFinite(stipendNum) && stipendNum > 0;
  const stipendLabel = isPaid ? `INR ${formatIndianWhole(stipendNum)} / month` : "Unpaid (No Monetary Stipend)";
  const offerRef = formatOfferReference(input.offerId, input.issueDate).replace(/^OFF-/, "INT-");
  const sigName = input.signatoryName || brand.default_signatory_name;
  const sigTitle = input.signatoryTitle || brand.default_signatory_title;
  const firstName = String(input.candidateName || "Intern").trim().split(/\s+/)[0] || "Intern";

  // PAGE 1 — INTERNSHIP OFFER LETTER
  const p1 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p1, 1, 2);

  let y = PAGE_H - 114;
  p1.drawText(issueStr, { x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(issueStr, 8.8), y, size: 8.8, font: fontRegular, color: MUTED });
  p1.drawText(`Ref: ${offerRef}`, { x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(`Ref: ${offerRef}`, 8.4), y: y - 13, size: 8.4, font: fontRegular, color: MUTED });

  p1.drawText("To,", { x: MARGIN_X, y: y - 14, size: 9.5, font: fontRegular, color: MUTED });
  y -= 30;
  p1.drawText(sanitizeForPdfWinAnsi(input.candidateName), { x: MARGIN_X, y, size: 10.2, font: fontBold, color: INK });
  y -= 14;
  for (const line of String(input.candidateAddress || location).split(/\n|,/).map((s) => s.trim()).filter(Boolean).slice(0, 3)) {
    p1.drawText(sanitizeForPdfWinAnsi(line), { x: MARGIN_X, y, size: 9.4, font: fontRegular, color: BODY });
    y -= 13;
  }

  y -= 26;
  p1.drawText("INTERNSHIP OFFER LETTER", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p1.drawText(sanitizeForPdfWinAnsi(input.designation), { x: MARGIN_X, y, size: 14.5, font: fontBold, color: INK });

  y -= 28;
  p1.drawText(sanitizeForPdfWinAnsi(`Dear ${firstName},`), { x: MARGIN_X, y, size: 9.8, font: fontRegular, color: INK });
  y -= 19;

  y = drawParagraph(
    p1,
    `We are pleased to offer you a ${durationMonths}-month ${isPaid ? "stipend-supported" : "unpaid"} internship opportunity with ${brand.company_name} as ${input.designation} in our ${dept} team, subject to the terms and conditions set out in this letter and Annexure A.`,
    y, fontRegular, 9.5, 14.5
  );
  y -= 9;
  y = drawParagraph(
    p1,
    "This internship is designed as a structured learning and practical training engagement under the guidance of our team. Upon successful completion, you will be eligible for an official Internship Completion Certificate.",
    y, fontRegular, 9.5, 14.5
  );

  // Borderless hairline Key Internship Terms table
  y -= 22;
  p1.drawText("KEY INTERNSHIP TERMS", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 10;
  const rows: Array<[string, string]> = [
    ["Internship Role / Track", input.designation],
    ["Department", dept],
    ["Work Location / Mode", location],
    ["Duration", durationLabel],
    ["Start Date", startStr],
    ["Expected End Date", endStr],
    ["Stipend / Compensation", stipendLabel],
    ...(expiryStr ? [["Offer Valid Until", expiryStr] as [string, string]] : []),
  ];
  const valueX = MARGIN_X + CONTENT_W * 0.38;
  p1.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: 0.75, color: RULE_DARK });
  rows.forEach(([label, value], idx) => {
    const midY = y - 14;
    p1.drawText(sanitizeForPdfWinAnsi(label), { x: MARGIN_X, y: midY, size: 9.2, font: fontRegular, color: MUTED });
    p1.drawText(sanitizeForPdfWinAnsi(value), { x: valueX, y: midY, size: 9.4, font: label.startsWith("Stipend") || label === "Duration" ? fontBold : fontRegular, color: INK });
    y -= 22;
    p1.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: idx === rows.length - 1 ? 0.75 : 0.4, color: idx === rows.length - 1 ? RULE_DARK : RULE_LIGHT });
  });

  y -= 22;
  y = drawParagraph(
    p1,
    isPaid
      ? "Please note that this internship is a temporary training engagement and does not constitute an offer of permanent employment. Detailed terms are outlined in Annexure A."
      : "Please note that this is strictly an unpaid educational and training internship carrying no monetary stipend, salary, or employee benefits, and does not constitute an employment contract or guarantee of future full-time employment. Detailed terms are outlined in Annexure A.",
    y, fontRegular, 9.3, 14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "Kindly review and confirm your acceptance by signing Annexure A within 3 days of receiving this offer; otherwise this offer will lapse automatically.",
    y, fontRegular, 9.3, 14
  );

  y = Math.max(120, y - 34);
  p1.drawText("Sincerely,", { x: MARGIN_X, y, size: 9.5, font: fontRegular, color: BODY });
  y -= 13;
  p1.drawText(sanitizeForPdfWinAnsi(`For ${brand.company_name}`), { x: MARGIN_X, y, size: 9.4, font: fontBold, color: INK });
  if (sigImg) {
    const sSz = fitContain(sigImg, 132, 42);
    p1.drawImage(sigImg, { x: MARGIN_X, y: y - sSz.height - 6, width: sSz.width, height: sSz.height });
    y -= sSz.height + 12;
  } else {
    y -= 38;
  }
  p1.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + 160, y }, thickness: 0.5, color: RULE_LIGHT });
  y -= 13;
  p1.drawText(sanitizeForPdfWinAnsi(sigName), { x: MARGIN_X, y, size: 9.5, font: fontBold, color: INK });
  y -= 12;
  p1.drawText(sanitizeForPdfWinAnsi(sigTitle), { x: MARGIN_X, y, size: 8.6, font: fontRegular, color: MUTED });

  // PAGE 2 — ANNEXURE A (GLOBAL-STANDARD INTERNSHIP TERMS) + ACCEPTANCE
  const p2 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p2, 2, 2);
  y = PAGE_H - 116;

  p2.drawText("ANNEXURE A", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 19;
  p2.drawText("Terms and Conditions of Internship", { x: MARGIN_X, y, size: 13.0, font: fontBold, color: INK });
  y -= 12;
  p2.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: 0.5, color: RULE_LIGHT });
  y -= 18;

  const clauses: Array<[string, string]> = [
    [
      "1. Nature of Engagement & Compensation",
      isPaid
        ? `This internship is a temporary training engagement lasting ${durationLabel.toLowerCase()}. You will receive a fixed monthly stipend of INR ${formatIndianWhole(stipendNum)}, subject to applicable statutory withholdings (if any). No additional employee benefits or PF/ESIC contributions apply unless required by law.`
        : `This internship is a voluntary, unpaid educational and practical training engagement lasting ${durationLabel.toLowerCase()}. No monetary stipend, salary, bonus, or employment benefits shall be payable. This engagement does not create an employer-employee relationship.`,
    ],
    [
      "2. Schedule, Attendance & Mentorship",
      "You will work alongside an assigned mentor following agreed project hours and review check-ins. Consistent participation, timely communication, and adherence to milestone deadlines are expected throughout the engagement.",
    ],
    [
      "3. Academic Compliance & Documentation",
      "If you are currently enrolled in a college or university, you are responsible for obtaining any required academic approval or No Objection Certificate (NOC) and submitting valid identity proof before commencing.",
    ],
    [
      "4. Confidentiality, Data Privacy & Intellectual Property",
      "All source code, documents, research, designs, credentials, and company or client data created or accessed during the internship are strictly confidential and remain the sole intellectual property of the company (or its designated client). Confidentiality obligations survive the end of the internship.",
    ],
    [
      "5. Code of Conduct, Early Separation & Asset Return",
      "You agree to follow workplace conduct, information security, and anti-harassment policies. Either party may conclude the internship early with 7 days' written notice; the company may terminate immediately for misconduct or policy breach. All company access, records, and property must be returned immediately on separation.",
    ],
    [
      "6. Completion Certificate & No Guarantee of Employment",
      "An official Internship Completion Certificate will be issued upon satisfactory completion of the full term, deliverables, and exit clearance. Successful completion does not guarantee an offer of full-time employment.",
    ],
  ];

  for (const [heading, body] of clauses) {
    p2.drawText(sanitizeForPdfWinAnsi(heading), { x: MARGIN_X, y, size: 9.4, font: fontBold, color: INK });
    y -= 13.5;
    y = drawParagraph(p2, body, y, fontRegular, 8.9, 13.0);
    y -= 9;
  }

  // Acknowledgement and Acceptance
  y -= 14;
  p2.drawText("ACKNOWLEDGEMENT & ACCEPTANCE", { x: MARGIN_X, y, size: 8.0, font: fontBold, color: MUTED });
  y -= 7;
  p2.drawLine({ start: { x: MARGIN_X, y }, end: { x: PAGE_W - MARGIN_X, y }, thickness: 0.75, color: RULE_DARK });
  y -= 16;

  y = drawParagraph(
    p2,
    `I, ${input.candidateName}, confirm that I have read, understood, and accepted the terms of this ${isPaid ? "stipend-supported" : "unpaid"} ${durationMonths}-month internship offer with ${brand.company_name}.`,
    y, fontRegular, 9.0, 13.5
  );
  y -= 30;

  const colGap = 44;
  const colW = (CONTENT_W - colGap) / 2;
  const rightColX = MARGIN_X + colW + colGap;

  const drawSignLine = (x: number, ly: number, label: string, value?: string | null, accent = false) => {
    if (value) {
      p2.drawText(sanitizeForPdfWinAnsi(value), { x, y: ly + 6, size: 9.0, font: accent ? fontBold : fontRegular, color: accent ? TEAL : INK });
    }
    p2.drawLine({ start: { x, y: ly }, end: { x: x + colW, y: ly }, thickness: 0.6, color: RULE_DARK });
    p2.drawText(label, { x, y: ly - 11, size: 7.8, font: fontRegular, color: MUTED });
  };

  drawSignLine(MARGIN_X, y, "Intern Signature", input.signature ? `Electronically signed via ${input.signature.provider || "Aasthix E-Sign"}` : null, Boolean(input.signature));
  drawSignLine(rightColX, y, "Date", input.signature?.signedAt ? formatLongDate(input.signature.signedAt) : null);
  y -= 44;
  drawSignLine(MARGIN_X, y, "Full Legal Name", input.signature?.signedByName || null);
  drawSignLine(rightColX, y, "Place", input.signature?.signedIp ? `${location} (IP: ${input.signature.signedIp})` : null);

  if (input.signature?.documentSha256) {
    y -= 28;
    p2.drawText(`Verified Document SHA-256: ${input.signature.documentSha256}`, { x: MARGIN_X, y, size: 6.7, font: fontRegular, color: MUTED });
  }

  const bytes = await pdf.save();
  const buffer = Buffer.from(bytes);
  return { buffer, sha256: sha256Hex(buffer) };
}

/**
 * Generates an executive 1-page A4 Landscape Internship Completion Certificate PDF.
 */
export async function generateInternshipCertificatePdf(input: {
  offerId: number | string;
  companyName: string;
  candidateName: string;
  designation: string;
  department?: string | null;
  durationMonths?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  issueDate?: string | Date | null;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  branding?: Partial<OfferBrandSettings> | null;
}): Promise<{ buffer: Buffer; sha256: string }> {
  const pdf = await PDFDocument.create();
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const logoImg = await tryEmbedLogo(pdf);
  const sigImg = await tryEmbedSignatureBlob(pdf, input.branding?.signature_image_blob ?? null);

  const brand: OfferBrandSettings = {
    ...DEFAULT_OFFER_BRAND,
    ...(input.branding || {}),
    company_name: input.branding?.company_name || input.companyName || DEFAULT_OFFER_BRAND.company_name,
  };

  const W = 841.89; // A4 Landscape
  const H = 595.28;
  const INK = rgb(0.08, 0.11, 0.16);
  const BODY = rgb(0.2, 0.24, 0.31);
  const MUTED = rgb(0.41, 0.45, 0.52);
  const RULE_DARK = rgb(0.12, 0.16, 0.23);
  const RULE_LIGHT = rgb(0.79, 0.84, 0.89);

  const page = pdf.addPage([W, H]);

  // Subtle double-hairline executive frame
  page.drawRectangle({ x: 28, y: 28, width: W - 56, height: H - 56, borderColor: RULE_DARK, borderWidth: 1.1 });
  page.drawRectangle({ x: 35, y: 35, width: W - 70, height: H - 70, borderColor: RULE_LIGHT, borderWidth: 0.6 });

  const centerText = (text: string, y: number, size: number, font: PDFFont, color = INK) => {
    const safe = sanitizeForPdfWinAnsi(text);
    page.drawText(safe, { x: W / 2 - font.widthOfTextAtSize(safe, size) / 2, y, size, font, color });
  };

  // Header logo + brand
  if (logoImg) {
    const sz = fitContain(logoImg, 54, 48);
    page.drawImage(logoImg, { x: W / 2 - sz.width / 2, y: H - 104, width: sz.width, height: sz.height });
  }
  centerText(brand.company_name.toUpperCase(), H - 128, 12.5, fontBold, INK);
  centerText(brand.tagline.toUpperCase(), H - 142, 7.2, fontRegular, MUTED);

  // Title
  centerText("CERTIFICATE OF INTERNSHIP", H - 200, 26, fontBold, INK);
  page.drawLine({ start: { x: W / 2 - 110, y: H - 214 }, end: { x: W / 2 + 110, y: H - 214 }, thickness: 0.8, color: RULE_DARK });

  centerText("THIS IS TO CERTIFY THAT", H - 248, 9.2, fontBold, MUTED);
  centerText(String(input.candidateName || "INTERN").toUpperCase(), H - 290, 24, fontBold, INK);
  page.drawLine({ start: { x: W / 2 - 170, y: H - 302 }, end: { x: W / 2 + 170, y: H - 302 }, thickness: 0.6, color: RULE_LIGHT });

  const durationMonths = Math.max(1, Math.min(24, Number(input.durationMonths || 6)));
  const durationLabel = `${durationMonths}-month`;
  const startIso = input.startDate || null;
  const endIso = input.endDate || computeEndDateIso(startIso, durationMonths);
  const dateClause = startIso && endIso ? `from ${formatLongDate(startIso)} to ${formatLongDate(endIso)}` : `for a duration of ${durationMonths} ${durationMonths === 1 ? "month" : "months"}`;
  const dept = input.department || "Engineering & Product Development";

  centerText(
    `has successfully completed a ${durationLabel} internship as ${input.designation} in the ${dept} team`,
    H - 336, 11.5, fontRegular, BODY
  );
  centerText(dateClause + ".", H - 356, 11.5, fontRegular, BODY);
  centerText(
    "During the internship, they demonstrated dedication, professionalism, and willingness to learn. We wish them every success ahead.",
    H - 392, 10.2, fontItalic, MUTED
  );

  // Bottom signature & certificate metadata row
  const certRef = formatOfferReference(input.offerId, input.issueDate).replace(/^OFF-/, "CERT-INT-");
  const issueStr = formatLongDate(input.issueDate || new Date());
  const sigName = input.signatoryName || brand.default_signatory_name;
  const sigTitle = input.signatoryTitle || brand.default_signatory_title;

  // Left: Date & Certificate ID
  page.drawText(`Issue Date: ${issueStr}`, { x: 86, y: 108, size: 9.2, font: fontRegular, color: BODY });
  page.drawText(`Certificate ID: ${certRef}`, { x: 86, y: 92, size: 8.6, font: fontRegular, color: MUTED });
  page.drawText(sanitizeForPdfWinAnsi(brand.website || "www.aasthix.com"), { x: 86, y: 76, size: 8.2, font: fontRegular, color: MUTED });

  // Right: Director signature
  const sigX = W - 246;
  if (sigImg) {
    const sSz = fitContain(sigImg, 132, 44);
    page.drawImage(sigImg, { x: sigX, y: 120, width: sSz.width, height: sSz.height });
  }
  page.drawLine({ start: { x: sigX, y: 114 }, end: { x: sigX + 160, y: 114 }, thickness: 0.6, color: RULE_DARK });
  page.drawText(sanitizeForPdfWinAnsi(sigName), { x: sigX, y: 98, size: 9.8, font: fontBold, color: INK });
  page.drawText(sanitizeForPdfWinAnsi(sigTitle), { x: sigX, y: 84, size: 8.6, font: fontRegular, color: MUTED });

  const bytes = await pdf.save();
  const buffer = Buffer.from(bytes);
  return { buffer, sha256: sha256Hex(buffer) };
}

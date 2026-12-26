import { createHash } from "crypto";
import { readFile } from "fs/promises";
import path from "path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { formatOfferDate, formatOfferReference } from "@/lib/offers/templates";
import { computeOfferBreakupTotals, formatIndianWhole, type OfferCtcBreakup } from "@/lib/offers/ctcBreakup";
import { DEFAULT_OFFER_BRAND, isValidJpegSignature, isValidPngSignature, type OfferBrandSettings } from "@/lib/offers/branding";

export type OfferPdfInput = {
  offerId: number | string;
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
    .replace(/₹/g, "Rs. ")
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

async function tryEmbedSignatureBlob(pdf: PDFDocument, blob?: Buffer | null): Promise<PDFImage | null> {
  if (!blob || blob.length < 16) return null;
  try {
    if (isValidPngSignature(blob)) return await pdf.embedPng(blob);
    if (isValidJpegSignature(blob)) return await pdf.embedJpg(blob);
  } catch {
    return null;
  }
  return null;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function formatDashDate(value: string | Date | null | undefined): string {
  if (!value) return "To be mutually agreed";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return sanitizeForPdfWinAnsi(String(value));
  const day = String(d.getDate()).padStart(2, "0");
  const month = new Intl.DateTimeFormat("en-IN", { month: "short" }).format(d);
  return `${day}-${month}-${d.getFullYear()}`;
}

function drawSplitBar(page: PDFPage, x: number, y: number, width: number, height: number) {
  const cyanW = Math.round(width * 0.52);
  page.drawRectangle({ x, y, width: cyanW, height, color: rgb(0.08, 0.67, 0.88) });
  page.drawRectangle({ x: x + cyanW, y, width: width - cyanW, height, color: rgb(0.24, 0.25, 0.28) });
}

/**
 * Generates the official 4-page AASTHIX TALENT Offer Letter PDF:
 * - Page 1: Letterhead, OFFER OF EMPLOYMENT, Employment Details table, BGV & 3-day validity, Director signatory
 * - Page 2: Annexure A — Terms & Conditions (Clauses 1–7)
 * - Page 3: Annexure A (Clauses 8–10) + Annexure B — Compensation summary table
 * - Page 4: Side-by-side CTC Breakup table + Net Salary in Words + Acknowledgement & Acceptance table
 */
export async function generateOfferPdf(input: OfferPdfInput): Promise<{ buffer: Buffer; sha256: string }> {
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

  const PAGE_W = 595.28; // A4
  const PAGE_H = 841.89;
  const MARGIN_X = 54;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const BAR_X = 48;
  const BAR_W = PAGE_W - BAR_X * 2;

  const NAVY = rgb(0.09, 0.21, 0.36);
  const DARK = rgb(0.11, 0.13, 0.16);
  const MUTED = rgb(0.32, 0.35, 0.4);
  const MAROON_HDR = rgb(0.76, 0.56, 0.56);
  const MAROON_LIGHT = rgb(0.88, 0.78, 0.78);
  const BORDER = rgb(0.25, 0.27, 0.3);

  const drawChrome = (page: PDFPage) => {
    // Top-left logo + company name + tagline
    const topY = PAGE_H - 32;
    if (logoImg) {
      const sz = fitContain(logoImg, 48, 42);
      page.drawImage(logoImg, { x: MARGIN_X, y: topY - sz.height, width: sz.width, height: sz.height });
    }
    const textX = logoImg ? MARGIN_X + 58 : MARGIN_X;
    page.drawText(sanitizeForPdfWinAnsi(brand.company_name), {
      x: textX,
      y: topY - 19,
      size: 14,
      font: fontBold,
      color: DARK,
    });
    page.drawText(sanitizeForPdfWinAnsi(brand.tagline), {
      x: textX,
      y: topY - 33,
      size: 9,
      font: fontRegular,
      color: MUTED,
    });

    // Top-right contact info
    const contacts = [brand.phone, brand.email, brand.website].filter(Boolean);
    contacts.forEach((line, idx) => {
      const txt = sanitizeForPdfWinAnsi(line);
      page.drawText(txt, {
        x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(txt, 8.8),
        y: topY - 11 - idx * 12,
        size: 8.8,
        font: fontRegular,
        color: MUTED,
      });
    });

    // Top cyan + charcoal bar
    drawSplitBar(page, BAR_X, PAGE_H - 92, BAR_W, 4);

    // Bottom cyan + charcoal bar + address
    drawSplitBar(page, BAR_X, 66, BAR_W, 4);
    const addr1 = sanitizeForPdfWinAnsi(brand.address_line_1);
    const addr2 = sanitizeForPdfWinAnsi(brand.address_line_2);
    page.drawText(addr1, {
      x: PAGE_W / 2 - fontRegular.widthOfTextAtSize(addr1, 8) / 2,
      y: 48,
      size: 8,
      font: fontRegular,
      color: DARK,
    });
    page.drawText(addr2, {
      x: PAGE_W / 2 - fontRegular.widthOfTextAtSize(addr2, 8) / 2,
      y: 37,
      size: 8,
      font: fontRegular,
      color: DARK,
    });
  };

  const drawKvTable = (
    page: PDFPage,
    startY: number,
    rows: Array<[string, string]>,
    leftColRatio = 0.42,
    rowH = 22
  ) => {
    const leftW = CONTENT_W * leftColRatio;
    const rightW = CONTENT_W - leftW;
    let y = startY;
    for (const [label, value] of rows) {
      page.drawRectangle({ x: MARGIN_X, y: y - rowH, width: leftW, height: rowH, borderColor: BORDER, borderWidth: 0.7 });
      page.drawRectangle({ x: MARGIN_X + leftW, y: y - rowH, width: rightW, height: rowH, borderColor: BORDER, borderWidth: 0.7 });
      const lTxt = sanitizeForPdfWinAnsi(label);
      const vTxt = sanitizeForPdfWinAnsi(value);
      page.drawText(lTxt, { x: MARGIN_X + leftW / 2 - fontRegular.widthOfTextAtSize(lTxt, 9.5) / 2, y: y - 14.5, size: 9.5, font: fontRegular, color: DARK });
      page.drawText(vTxt, { x: MARGIN_X + leftW + rightW / 2 - fontRegular.widthOfTextAtSize(vTxt, 9.5) / 2, y: y - 14.5, size: 9.5, font: fontRegular, color: DARK });
      y -= rowH;
    }
    return y;
  };

  const drawParagraph = (page: PDFPage, text: string, y: number, font: PDFFont, size: number, lineH: number, color = DARK) => {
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

  const offerRef = formatOfferReference(input.offerId, input.issueDate);
  const empType = input.employmentType || "Contract To Hire";
  const location = input.workLocation || "Bangalore";
  const dept = input.department || "Engineering & Product Development";
  const probationMonths = input.probationMonths ?? 6;
  const noticeDays = input.noticePeriodDays ?? 30;
  const issueStr = formatDashDate(input.issueDate || new Date());
  const dojStr = formatDashDate(input.joiningDate);
  const breakup = computeOfferBreakupTotals(input.ctcBreakup, input.ctcAnnual);
  const sigName = input.signatoryName || brand.default_signatory_name;
  const sigTitle = input.signatoryTitle || brand.default_signatory_title;

  // =========================================================================
  // PAGE 1 — OFFER OF EMPLOYMENT
  // =========================================================================
  const p1 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p1);

  let y = PAGE_H - 118;
  const title = "OFFER OF EMPLOYMENT";
  p1.drawText(title, { x: PAGE_W / 2 - fontBold.widthOfTextAtSize(title, 11.5) / 2, y, size: 11.5, font: fontBold, color: DARK });
  y -= 18;
  p1.drawText(issueStr, { x: PAGE_W - MARGIN_X - fontBold.widthOfTextAtSize(issueStr, 9.5), y, size: 9.5, font: fontBold, color: DARK });

  y -= 14;
  p1.drawText("To,", { x: MARGIN_X, y, size: 10, font: fontRegular, color: DARK });
  y -= 15;
  p1.drawText(sanitizeForPdfWinAnsi(input.candidateName).toUpperCase(), { x: MARGIN_X, y, size: 10, font: fontBold, color: DARK });
  y -= 14;
  const addrLines = String(input.candidateAddress || location)
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3);
  for (const line of addrLines) {
    p1.drawText(sanitizeForPdfWinAnsi(line), { x: MARGIN_X, y, size: 9.8, font: fontRegular, color: DARK });
    y -= 13.5;
  }

  y -= 18;
  p1.drawText(sanitizeForPdfWinAnsi(`Subject: Offer of Employment - ${input.designation}`), {
    x: MARGIN_X,
    y,
    size: 10,
    font: fontBold,
    color: DARK,
  });
  y -= 20;
  p1.drawText(sanitizeForPdfWinAnsi(`Dear ${input.candidateName},`), { x: MARGIN_X, y, size: 10, font: fontRegular, color: DARK });
  y -= 18;

  y = drawParagraph(
    p1,
    `We are pleased to offer you employment with Aasthix in the position of ${input.designation} subject to the terms and conditions set out in this letter and the attached annexures.`,
    y,
    fontRegular,
    9.8,
    14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "We believe your technical expertise and problem-solving abilities will be a valuable addition to the client's engineering team and will contribute significantly to the organization's business and technology goals.",
    y,
    fontRegular,
    9.8,
    14
  );
  y -= 16;

  p1.drawText("Employment Details", { x: MARGIN_X, y, size: 10.5, font: fontBold, color: NAVY });
  y -= 10;
  y = drawKvTable(
    p1,
    y,
    [
      ["Designation", input.designation],
      ["Department", dept],
      ["Work Location", location],
      ["Date of Joining", dojStr],
      ["Employment Type", empType],
    ],
    0.42,
    21
  );

  y -= 20;
  y = drawParagraph(
    p1,
    "This offer is subject to your acceptance of this letter, satisfactory submission and verification of the required documents, successful completion of background or reference checks where applicable, and compliance with company policies in force from time to time.",
    y,
    fontRegular,
    9.8,
    14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "Your detailed terms and conditions of employment are provided in Annexure A. Compensation and benefits are outlined in Annexure B. These annexures form an integral part of this offer letter.",
    y,
    fontRegular,
    9.8,
    14
  );
  y -= 8;
  y = drawParagraph(
    p1,
    "Please note that your appointment with us is subject to getting the receipt of a satisfactory response from the background verification check. Furthermore, the said appointment letter is valid only within 3 days from signing otherwise this offer becomes null and void.",
    y,
    fontRegular,
    9.8,
    14
  );

  // Signatory block
  y = Math.max(150, y - 36);
  p1.drawText("Regards,", { x: MARGIN_X, y, size: 10.5, font: fontBold, color: DARK });
  if (sigImg) {
    const sSz = fitContain(sigImg, 110, 42);
    p1.drawImage(sigImg, { x: MARGIN_X, y: y - sSz.height - 4, width: sSz.width, height: sSz.height });
    y -= sSz.height + 16;
  } else {
    y -= 34;
  }
  p1.drawText(sanitizeForPdfWinAnsi(sigName), { x: MARGIN_X, y, size: 9.8, font: fontBold, color: DARK });
  y -= 13;
  p1.drawText(sanitizeForPdfWinAnsi(sigTitle), { x: MARGIN_X, y, size: 9.2, font: fontRegular, color: MUTED });
  p1.drawText(`Ref: ${offerRef}`, {
    x: PAGE_W - MARGIN_X - fontRegular.widthOfTextAtSize(`Ref: ${offerRef}`, 8),
    y,
    size: 8,
    font: fontRegular,
    color: MUTED,
  });

  // =========================================================================
  // PAGE 2 — ANNEXURE A (CLAUSES 1–7)
  // =========================================================================
  const p2 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p2);
  y = PAGE_H - 122;

  p2.drawText("Annexure A", { x: MARGIN_X, y, size: 12, font: fontBold, color: NAVY });
  y -= 20;
  p2.drawText("Terms and Conditions of Employment", { x: MARGIN_X, y, size: 10.5, font: fontBold, color: DARK });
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
    p2.drawText(sanitizeForPdfWinAnsi(heading), { x: MARGIN_X, y, size: 10.2, font: fontBold, color: NAVY });
    y -= 16;
    y = drawParagraph(p2, body, y, fontRegular, 9.5, 14.5);
    y -= 12;
  }

  // =========================================================================
  // PAGE 3 — ANNEXURE A (CLAUSES 8–10) + ANNEXURE B (COMPENSATION)
  // =========================================================================
  const p3 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p3);
  y = PAGE_H - 122;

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
    p3.drawText(sanitizeForPdfWinAnsi(heading), { x: MARGIN_X, y, size: 10.2, font: fontBold, color: NAVY });
    y -= 16;
    y = drawParagraph(p3, body, y, fontRegular, 9.5, 14.5);
    y -= 14;
  }

  y -= 6;
  p3.drawText("Annexure B", { x: MARGIN_X, y, size: 11.5, font: fontBold, color: NAVY });
  y -= 18;
  p3.drawText("Compensation", { x: MARGIN_X, y, size: 10.2, font: fontBold, color: DARK });
  y -= 12;

  drawKvTable(
    p3,
    y,
    [
      ["Employee Name", String(input.candidateName || "").toUpperCase()],
      ["Designation", input.designation],
      ["Salary", breakup.lpaLabel],
      ["Date of Joining", formatOfferDate(input.joiningDate)],
    ],
    0.42,
    24
  );

  // =========================================================================
  // PAGE 4 — CTC BREAKUP + ACKNOWLEDGEMENT & ACCEPTANCE
  // =========================================================================
  const p4 = pdf.addPage([PAGE_W, PAGE_H]);
  drawChrome(p4);
  y = PAGE_H - 122;

  p4.drawText("CTC Breakup", { x: MARGIN_X, y, size: 11.2, font: fontBold, color: NAVY });
  y -= 14;

  // Dual-column table matching exact layout (Income | Deductions)
  const wLabelL = CONTENT_W * 0.28;
  const wAnnL = CONTENT_W * 0.125;
  const wMonL = CONTENT_W * 0.095;
  const wLabelR = CONTENT_W * 0.255;
  const wAnnR = CONTENT_W * 0.13;
  const wMonR = CONTENT_W - (wLabelL + wAnnL + wMonL + wLabelR + wAnnR);
  const halfL = wLabelL + wAnnL + wMonL;
  const halfR = CONTENT_W - halfL;
  const rowH = 18;

  const drawCell = (x: number, cy: number, w: number, h: number, txt: string, align: "left" | "center" | "right", bold = false, fill?: ReturnType<typeof rgb>, size = 8.2) => {
    if (fill) p4.drawRectangle({ x, y: cy - h, width: w, height: h, color: fill, borderColor: BORDER, borderWidth: 0.6 });
    else p4.drawRectangle({ x, y: cy - h, width: w, height: h, borderColor: BORDER, borderWidth: 0.6 });
    if (!txt) return;
    const f = bold ? fontBold : fontRegular;
    const safe = sanitizeForPdfWinAnsi(txt);
    const tw = f.widthOfTextAtSize(safe, size);
    const tx = align === "center" ? x + (w - tw) / 2 : align === "right" ? x + w - tw - 4 : x + 4;
    p4.drawText(safe, { x: tx, y: cy - h / 2 - size / 3, size, font: f, color: DARK });
  };

  // Header row 1: Income | Deductions
  drawCell(MARGIN_X, y, halfL, rowH, "Income", "center", true, MAROON_HDR, 9);
  drawCell(MARGIN_X + halfL, y, halfR, rowH, "Deductions", "center", true, MAROON_HDR, 9);
  y -= rowH;

  // Header row 2
  let cx = MARGIN_X;
  drawCell(cx, y, wLabelL, rowH, "Particulars", "left", true, MAROON_LIGHT); cx += wLabelL;
  drawCell(cx, y, wAnnL, rowH, "Annual", "center", true, MAROON_LIGHT); cx += wAnnL;
  drawCell(cx, y, wMonL, rowH, "Monthly", "center", true, MAROON_LIGHT); cx += wMonL;
  drawCell(cx, y, wLabelR, rowH, "Particulars", "left", true, MAROON_LIGHT); cx += wLabelR;
  drawCell(cx, y, wAnnR, rowH, "Annual", "center", true, MAROON_LIGHT); cx += wAnnR;
  drawCell(cx, y, wMonR, rowH, "Monthly", "center", true, MAROON_LIGHT);
  y -= rowH;

  // 8 body rows (matching sample visual density)
  const totalBodyRows = 8;
  for (let i = 0; i < totalBodyRows; i++) {
    const inc = breakup.incomeRows[i];
    const ded = breakup.deductionRows[i];
    cx = MARGIN_X;
    drawCell(cx, y, wLabelL, rowH, inc?.label || "", "left"); cx += wLabelL;
    drawCell(cx, y, wAnnL, rowH, inc ? formatIndianWhole(inc.annual) : "", "right"); cx += wAnnL;
    drawCell(cx, y, wMonL, rowH, inc ? formatIndianWhole(inc.monthly) : "", "right"); cx += wMonL;
    drawCell(cx, y, wLabelR, rowH, ded?.label || "", "left"); cx += wLabelR;
    drawCell(cx, y, wAnnR, rowH, ded ? formatIndianWhole(ded.annual) : "", "right"); cx += wAnnR;
    drawCell(cx, y, wMonR, rowH, ded ? formatIndianWhole(ded.monthly) : "", "right");
    y -= rowH;
  }

  // Total row
  cx = MARGIN_X;
  drawCell(cx, y, wLabelL, rowH, "Total", "left", true); cx += wLabelL;
  drawCell(cx, y, wAnnL, rowH, formatIndianWhole(breakup.totalAnnualIncome), "right", true); cx += wAnnL;
  drawCell(cx, y, wMonL, rowH, formatIndianWhole(breakup.totalMonthlyIncome), "right", true); cx += wMonL;
  drawCell(cx, y, wLabelR, rowH, "Total", "left", true); cx += wLabelR;
  drawCell(cx, y, wAnnR, rowH, formatIndianWhole(breakup.totalAnnualDeductions), "right", true); cx += wAnnR;
  drawCell(cx, y, wMonR, rowH, formatIndianWhole(breakup.totalMonthlyDeductions), "right", true);
  y -= rowH + 10;

  // Net Salary in Rs. + Words rows
  drawCell(MARGIN_X, y, wLabelL, rowH, "Net Salary in Rs.", "left", true, MAROON_HDR);
  drawCell(MARGIN_X + wLabelL, y, wAnnL, rowH, "", "right", false, MAROON_HDR);
  drawCell(MARGIN_X + wLabelL + wAnnL, y, CONTENT_W - wLabelL - wAnnL, rowH, formatIndianWhole(breakup.netMonthly), "right", true);
  y -= rowH;
  drawCell(MARGIN_X, y, wLabelL, rowH, "Net Salary in Words", "left", true, MAROON_HDR);
  drawCell(MARGIN_X + wLabelL, y, wAnnL, rowH, "", "left", false, MAROON_HDR);
  drawCell(MARGIN_X + wLabelL + wAnnL, y, CONTENT_W - wLabelL - wAnnL, rowH, breakup.netSalaryInWords.replace(/ Only$/, ""), "left", true, undefined, 7.6);

  // Acknowledgement and Acceptance
  y -= 52;
  p4.drawText("Acknowledgement and Acceptance", { x: MARGIN_X, y, size: 11, font: fontBold, color: NAVY });
  y -= 20;
  y = drawParagraph(
    p4,
    `I, ${input.candidateName}, have read and understood the terms and conditions of employment set out in this offer letter and the attached annexures, and I accept the offer of employment with Aasthix.`,
    y,
    fontRegular,
    9.8,
    14.5
  );
  y -= 12;

  const placeVal = input.signature?.signedIp ? `${location} (IP: ${input.signature.signedIp})` : "";
  const dateVal = input.signature?.signedAt ? formatDashDate(input.signature.signedAt) : "";
  const nameVal = input.signature?.signedByName || "";
  const sigVal = input.signature
    ? `Signed electronically via ${input.signature.provider || "Aasthix E-Sign"}`
    : "";

  y = drawKvTable(
    p4,
    y,
    [
      ["Place", placeVal],
      ["Date", dateVal],
      ["Candidate Name", nameVal],
      ["Candidate Signature", sigVal],
    ],
    0.38,
    30
  );

  if (input.signature?.documentSha256) {
    y -= 16;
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

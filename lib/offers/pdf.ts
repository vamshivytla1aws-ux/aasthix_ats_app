import { createHash } from "crypto";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { formatOfferCurrency, formatOfferDate, formatOfferReference } from "@/lib/offers/templates";

export type OfferPdfInput = {
  offerId: number | string;
  companyName: string;
  candidateName: string;
  candidateEmail?: string | null;
  designation: string;
  department?: string | null;
  workLocation?: string | null;
  employmentType?: string | null;
  currency?: string | null;
  ctcAnnual: number | string;
  fixedPay?: number | string | null;
  variablePay?: number | string | null;
  joiningBonus?: number | string | null;
  joiningDate?: string | null;
  expiryDate?: string | null;
  issueDate?: string | Date | null;
  renderedBody: string;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  signature?: {
    signedByName: string;
    signedAt: string | Date;
    signedIp?: string | null;
    provider?: string | null;
    documentSha256?: string | null;
  } | null;
};

/**
 * pdf-lib StandardFonts (Helvetica) only encode WinAnsi (Latin-1 + limited punctuation).
 * Convert common Unicode characters such as the Rupee sign (`₹`) cleanly so PDF generation never throws.
 */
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
  const paragraphs = safe.split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push("");
      continue;
    }
    const words = para.split(/\s+/);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
          current = word;
        } else {
          // Break unusually long token gracefully
          let chunk = "";
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function generateOfferPdf(input: OfferPdfInput): Promise<{ buffer: Buffer; sha256: string }> {
  const pdf = await PDFDocument.create();
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const marginX = 48;
  const marginBottom = 56;
  const contentWidth = pageWidth - marginX * 2;

  const brandDark = rgb(0.06, 0.11, 0.18);
  const accent = rgb(0.05, 0.58, 0.53);
  const textMain = rgb(0.11, 0.15, 0.2);
  const textMuted = rgb(0.39, 0.45, 0.55);
  const borderColor = rgb(0.82, 0.86, 0.9);
  const panelBg = rgb(0.96, 0.98, 0.99);

  const ref = formatOfferReference(input.offerId, input.issueDate);
  const company = sanitizeForPdfWinAnsi(input.companyName || "AASTHIX");

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 48;

  const addPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - 48;
    // Subtle continuation header
    page.drawText(`${company} — Offer Letter (${ref})`, {
      x: marginX,
      y,
      size: 8.5,
      font: fontRegular,
      color: textMuted,
    });
    y -= 20;
    page.drawLine({
      start: { x: marginX, y },
      end: { x: pageWidth - marginX, y },
      thickness: 0.5,
      color: borderColor,
    });
    y -= 22;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < marginBottom) addPage();
  };

  // Top banner
  page.drawRectangle({
    x: 0,
    y: pageHeight - 96,
    width: pageWidth,
    height: 96,
    color: brandDark,
  });
  page.drawRectangle({
    x: 0,
    y: pageHeight - 100,
    width: pageWidth,
    height: 4,
    color: accent,
  });

  page.drawText(company.toUpperCase(), {
    x: marginX,
    y: pageHeight - 46,
    size: 16,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText("LETTER OF OFFER", {
    x: marginX,
    y: pageHeight - 68,
    size: 10,
    font: fontRegular,
    color: rgb(0.75, 0.85, 0.87),
  });

  const refText = `Ref: ${ref}`;
  const dateText = `Date: ${formatOfferDate(input.issueDate || new Date())}`;
  page.drawText(refText, {
    x: pageWidth - marginX - fontBold.widthOfTextAtSize(refText, 9.5),
    y: pageHeight - 46,
    size: 9.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(dateText, {
    x: pageWidth - marginX - fontRegular.widthOfTextAtSize(dateText, 9),
    y: pageHeight - 64,
    size: 9,
    font: fontRegular,
    color: rgb(0.8, 0.85, 0.9),
  });

  y = pageHeight - 126;

  // Candidate & Role Summary Box
  const currency = input.currency || "INR";
  const boxHeight = 82;
  page.drawRectangle({
    x: marginX,
    y: y - boxHeight,
    width: contentWidth,
    height: boxHeight,
    color: panelBg,
    borderColor,
    borderWidth: 0.75,
  });

  const col1 = marginX + 14;
  const col2 = marginX + contentWidth / 2 + 8;
  const row1Y = y - 22;
  const row2Y = y - 48;
  const row3Y = y - 70;

  const drawKv = (label: string, val: string, x: number, rowY: number) => {
    page.drawText(label.toUpperCase(), { x, y: rowY + 10, size: 6.5, font: fontBold, color: textMuted });
    page.drawText(sanitizeForPdfWinAnsi(val).slice(0, 48), { x, y: rowY - 1, size: 9.5, font: fontBold, color: textMain });
  };

  drawKv("Candidate", input.candidateName, col1, row1Y);
  drawKv("Designation", input.designation, col2, row1Y);
  drawKv("Annual CTC", formatOfferCurrency(input.ctcAnnual, currency), col1, row2Y);
  drawKv("Location / Type", `${input.workLocation || "India"} · ${input.employmentType || "Full Time"}`, col2, row2Y);
  drawKv("Joining Date", formatOfferDate(input.joiningDate), col1, row3Y);
  drawKv("Valid Until", formatOfferDate(input.expiryDate), col2, row3Y);

  y -= boxHeight + 22;

  // Body lines
  const bodySize = 10;
  const lineHeight = 14.5;
  const lines = wrapText(input.renderedBody, fontRegular, bodySize, contentWidth);

  for (const line of lines) {
    if (line === "") {
      y -= lineHeight * 0.6;
      continue;
    }
    const isHeading = /^\d+\.\s+/.test(line);
    ensureSpace(isHeading ? lineHeight * 2 : lineHeight);
    page.drawText(line, {
      x: marginX,
      y,
      size: bodySize,
      font: isHeading ? fontBold : fontRegular,
      color: isHeading ? brandDark : textMain,
    });
    y -= lineHeight;
  }

  // Acceptance / E-Signature block
  ensureSpace(125);
  y -= 18;
  page.drawLine({
    start: { x: marginX, y },
    end: { x: pageWidth - marginX, y },
    thickness: 0.75,
    color: borderColor,
  });
  y -= 20;

  page.drawText("CANDIDATE ACCEPTANCE & ELECTRONIC SIGNATURE", {
    x: marginX,
    y,
    size: 8.5,
    font: fontBold,
    color: brandDark,
  });
  y -= 16;

  if (input.signature) {
    page.drawRectangle({
      x: marginX,
      y: y - 70,
      width: contentWidth,
      height: 70,
      color: rgb(0.93, 0.99, 0.96),
      borderColor: accent,
      borderWidth: 1,
    });
    page.drawText(`Electronically signed by: ${sanitizeForPdfWinAnsi(input.signature.signedByName)}`, {
      x: marginX + 12,
      y: y - 20,
      size: 11,
      font: fontBold,
      color: brandDark,
    });
    page.drawText(
      `Signed at: ${formatOfferDate(input.signature.signedAt)} (${new Date(input.signature.signedAt).toISOString()})`,
      { x: marginX + 12, y: y - 37, size: 8.5, font: fontRegular, color: textMain }
    );
    const metaParts = [
      input.signature.provider ? `Provider: ${input.signature.provider}` : null,
      input.signature.signedIp ? `IP: ${input.signature.signedIp}` : null,
    ].filter(Boolean);
    if (metaParts.length > 0) {
      page.drawText(sanitizeForPdfWinAnsi(metaParts.join("  |  ")), {
        x: marginX + 12,
        y: y - 50,
        size: 8,
        font: fontRegular,
        color: textMuted,
      });
    }
    if (input.signature.documentSha256) {
      page.drawText(`Document SHA-256: ${input.signature.documentSha256.slice(0, 48)}...`, {
        x: marginX + 12,
        y: y - 62,
        size: 7,
        font: fontRegular,
        color: textMuted,
      });
    }
  } else {
    page.drawText("Name: _____________________________     Signature: _____________________________     Date: ______________", {
      x: marginX,
      y: y - 16,
      size: 8.8,
      font: fontRegular,
      color: textMuted,
    });
    if (input.signatoryName) {
      page.drawText(
        `Authorized Signatory: ${sanitizeForPdfWinAnsi(input.signatoryName)}${input.signatoryTitle ? `, ${sanitizeForPdfWinAnsi(input.signatoryTitle)}` : ""}`,
        { x: marginX, y: y - 40, size: 8.5, font: fontRegular, color: textMain }
      );
    }
  }

  // Footer page numbers
  const pages = pdf.getPages();
  pages.forEach((p, idx) => {
    const label = `${company}  |  ${ref}  |  Page ${idx + 1} of ${pages.length}`;
    p.drawText(label, {
      x: pageWidth / 2 - fontRegular.widthOfTextAtSize(label, 7.5) / 2,
      y: 26,
      size: 7.5,
      font: fontRegular,
      color: textMuted,
    });
  });

  const bytes = await pdf.save();
  const buffer = Buffer.from(bytes);
  return { buffer, sha256: sha256Hex(buffer) };
}

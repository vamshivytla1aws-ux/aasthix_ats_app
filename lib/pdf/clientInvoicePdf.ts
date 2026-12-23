import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { readFile } from "node:fs/promises";
import path from "node:path";

export type ClientInvoiceParty = {
  name: string;
  addressLines: string[];
  gstin: string;
  stateName: string;
  stateCode: string;
};

export type ClientInvoicePdfData = {
  invoiceNumber: string;
  invoiceDateLabel: string;
  description: string;
  hsnSac: string;
  gstRatePercent: number;
  taxableAmountInr: number;
  igstAmountInr: number;
  totalAmountInr: number;
  amountInWords: string;
  taxInWords: string;
  seller: ClientInvoiceParty;
  consignee: ClientInvoiceParty;
  buyer: ClientInvoiceParty;
  deliveryNote?: string;
  paymentTerms?: string;
  referenceNo?: string;
  otherReferences?: string;
  buyerOrderNo?: string;
  buyerOrderDate?: string;
  dispatchDocNo?: string;
  deliveryNoteDate?: string;
  dispatchedThrough?: string;
  destination?: string;
  termsOfDelivery?: string;
};

const INK = rgb(0.07, 0.09, 0.14);
const MUTED = rgb(0.3, 0.35, 0.42);
const BORDER = rgb(0.24, 0.3, 0.37);
const BRAND_DARK = rgb(0.04, 0.24, 0.47); // deep Aasthix blue
const BRAND_ACCENT = rgb(0.01, 0.52, 0.78); // crisp sky-blue accent line
const HEADER_BG = rgb(0.94, 0.96, 0.99);
const TOTAL_BG = rgb(0.94, 0.96, 0.99);

let cachedLogoBytes: Buffer | null | undefined;
async function loadInvoiceLogoBytes(): Promise<Buffer | null> {
  if (cachedLogoBytes !== undefined) return cachedLogoBytes;
  const candidates = [
    path.join(process.cwd(), "public", "assets", "aasthix-invoice-logo.png"),
    path.join(process.cwd(), "public", "brand-logo.png"),
  ];
  for (const file of candidates) {
    try {
      const buf = await readFile(file);
      cachedLogoBytes = buf;
      return buf;
    } catch {
      // try next path
    }
  }
  cachedLogoBytes = null;
  return null;
}

function safeAscii(value: string) {
  return String(value || "")
    .replace(/\u20B9/g, "Rs. ")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, " ")
    .trim();
}

export function formatIndianAmount(value: number) {
  const num = Number.isFinite(value) ? value : 0;
  return num.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const clean = safeAscii(text);
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        current = word;
      } else {
        let rest = word;
        while (rest.length > 0) {
          let take = rest.length;
          while (take > 1 && font.widthOfTextAtSize(rest.slice(0, take), size) > maxWidth) {
            take -= 1;
          }
          lines.push(rest.slice(0, take));
          rest = rest.slice(take);
        }
        current = "";
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Draws a crisp vector Indian Rupee (₹) glyph because Helvetica lacks U+20B9. */
function drawRupeeGlyph(page: PDFPage, x: number, baselineY: number, height: number, thickness: number, color = INK) {
  const w = height * 0.56;
  const top = baselineY + height * 0.85;
  const mid = baselineY + height * 0.57;
  const curveBottom = baselineY + height * 0.34;
  const bowlRight = x + w * 0.78;
  page.drawLine({ start: { x, y: top }, end: { x: x + w, y: top }, thickness, color });
  page.drawLine({ start: { x, y: mid }, end: { x: x + w, y: mid }, thickness, color });
  page.drawLine({ start: { x: x + w * 0.44, y: top }, end: { x: bowlRight, y: top - height * 0.14 }, thickness, color });
  page.drawLine({ start: { x: bowlRight, y: top - height * 0.14 }, end: { x: bowlRight, y: curveBottom + height * 0.12 }, thickness, color });
  page.drawLine({ start: { x: bowlRight, y: curveBottom + height * 0.12 }, end: { x: x + w * 0.42, y: curveBottom }, thickness, color });
  page.drawLine({ start: { x: x + w * 0.42, y: curveBottom }, end: { x: x + w * 0.04, y: curveBottom }, thickness, color });
  page.drawLine({ start: { x: x + w * 0.06, y: curveBottom }, end: { x: x + w * 0.82, y: baselineY }, thickness, color });
  return w;
}

function drawRight(page: PDFPage, text: string, rightX: number, y: number, font: PDFFont, size: number, color = INK) {
  const clean = safeAscii(text);
  page.drawText(clean, { x: rightX - font.widthOfTextAtSize(clean, size), y, size, font, color });
}

function drawCenter(page: PDFPage, text: string, leftX: number, width: number, y: number, font: PDFFont, size: number, color = INK) {
  const clean = safeAscii(text);
  page.drawText(clean, { x: leftX + (width - font.widthOfTextAtSize(clean, size)) / 2, y, size, font, color });
}

function drawRect(page: PDFPage, x: number, y: number, w: number, h: number, fillColor?: ReturnType<typeof rgb>, thickness = 0.75) {
  page.drawRectangle({
    x,
    y,
    width: w,
    height: h,
    borderColor: BORDER,
    borderWidth: thickness,
    ...(fillColor ? { color: fillColor } : {}),
  });
}

export async function buildClientInvoicePdf(data: ClientInvoicePdfData): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const boldItalic = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  // Clean symmetric A4 page with professional larger typography & company logo
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const page = doc.addPage([PAGE_W, PAGE_H]);

  const M_L = 30;
  const W = PAGE_W - M_L * 2; // 535.28
  const RIGHT = M_L + W;
  const LEFT_W = 290; // Spacious seller / consignee / buyer column
  const RIGHT_X = M_L + LEFT_W;
  const RIGHT_W = W - LEFT_W; // 245.28
  const HALF_RW = RIGHT_W / 2;

  // --- BRANDED HEADER BAR (Logo + Company Name on left, Tax Invoice on right) ---
  const logoBytes = await loadInvoiceLogoBytes();
  let textStartX = M_L;
  if (logoBytes) {
    try {
      const logoImg = await doc.embedPng(logoBytes);
      const targetH = 38;
      const targetW = (logoImg.width / logoImg.height) * targetH;
      page.drawImage(logoImg, {
        x: M_L,
        y: PAGE_H - 58,
        width: targetW,
        height: targetH,
      });
      textStartX = M_L + targetW + 10;
    } catch {
      // continue cleanly without logo if decode fails
    }
  }
  const sellerHeaderName = safeAscii(data.seller.name);
  page.drawText(sellerHeaderName, {
    x: textStartX,
    y: PAGE_H - 43,
    size: 12.2,
    font: bold,
    color: BRAND_DARK,
  });
  drawRight(page, "Tax Invoice", RIGHT, PAGE_H - 43, bold, 18.5, BRAND_DARK);

  // Crisp Aasthix blue accent bar below header
  page.drawLine({
    start: { x: M_L, y: PAGE_H - 65 },
    end: { x: RIGHT, y: PAGE_H - 65 },
    thickness: 2,
    color: BRAND_ACCENT,
  });

  const TOP_Y = PAGE_H - 73;

  // --- SECTION 1: Seller / Consignee / Buyer + Right Metadata Grid ---
  const sellerH = 108;
  const consigneeH = 94;
  const buyerH = 108;
  const hdrTotalH = sellerH + consigneeH + buyerH; // 310
  const META_BOT = TOP_Y - hdrTotalH;

  const drawParty = (topY: number, height: number, heading: string | null, party: ClientInvoiceParty) => {
    drawRect(page, M_L, topY - height, LEFT_W, height);
    const padX = M_L + 8;
    const maxW = LEFT_W - 16;
    let cy = topY - 14.5;

    if (heading) {
      page.drawText(heading, { x: padX, y: cy, size: 8.8, font, color: MUTED });
      cy -= 14.5;
    }

    page.drawText(safeAscii(party.name), { x: padX, y: cy, size: 10.8, font: bold, color: INK });
    cy -= 14;

    // Reflow Seller address as a single smooth paragraph so no orphaned words break lines;
    // keep Consignee/Buyer explicit address line breaks clean.
    const addressSources = heading
      ? party.addressLines || []
      : [(party.addressLines || []).map((l) => l.trim()).filter(Boolean).join(" ")];
    for (const rawLine of addressSources) {
      for (const wl of wrapText(rawLine, font, 9.3, maxW)) {
        page.drawText(wl, { x: padX, y: cy, size: 9.3, font, color: INK });
        cy -= 12.1;
      }
    }

    cy -= 1.5;
    const colonX = padX + 70;
    const valX = colonX + 8;
    if (party.gstin) {
      if (heading) {
        page.drawText("GSTIN/UIN", { x: padX, y: cy, size: 9.2, font, color: MUTED });
        page.drawText(":", { x: colonX, y: cy, size: 9.2, font, color: MUTED });
        page.drawText(safeAscii(party.gstin), { x: valX, y: cy, size: 9.2, font: bold, color: INK });
      } else {
        const lbl = "GSTIN/UIN : ";
        page.drawText(lbl, { x: padX, y: cy, size: 9.2, font, color: MUTED });
        page.drawText(safeAscii(party.gstin), {
          x: padX + font.widthOfTextAtSize(lbl, 9.2),
          y: cy,
          size: 9.2,
          font: bold,
          color: INK,
        });
      }
      cy -= 12.5;
    }
    if (party.stateName) {
      const stateVal = `${safeAscii(party.stateName)}, Code : ${safeAscii(party.stateCode)}`;
      if (heading) {
        page.drawText("State Name", { x: padX, y: cy, size: 9.2, font, color: MUTED });
        page.drawText(":", { x: colonX, y: cy, size: 9.2, font, color: MUTED });
        page.drawText(stateVal, { x: valX, y: cy, size: 9.2, font, color: INK });
      } else {
        page.drawText(`State Name : ${stateVal}`, { x: padX, y: cy, size: 9.2, font, color: INK });
      }
    }
  };

  drawParty(TOP_Y, sellerH, null, data.seller);
  drawParty(TOP_Y - sellerH, consigneeH, "Consignee (Ship to)", data.consignee);
  drawParty(TOP_Y - sellerH - consigneeH, buyerH, "Buyer (Bill to)", data.buyer);

  // Right Metadata Grid (6 balanced rows × 36pt + Terms of Delivery)
  const metaRows: Array<[[string, string], [string, string]]> = [
    [["Invoice No.", data.invoiceNumber], ["Dated", data.invoiceDateLabel]],
    [["Delivery Note", data.deliveryNote || ""], ["Mode/Terms of Payment", data.paymentTerms || ""]],
    [["Reference No. & Date.", data.referenceNo || ""], ["Other References", data.otherReferences || ""]],
    [["Buyer's Order No.", data.buyerOrderNo || ""], ["Dated", data.buyerOrderDate || ""]],
    [["Dispatch Doc No.", data.dispatchDocNo || ""], ["Delivery Note Date", data.deliveryNoteDate || ""]],
    [["Dispatched through", data.dispatchedThrough || ""], ["Destination", data.destination || ""]],
  ];
  const rowH = 36;
  let my = TOP_Y;
  for (let i = 0; i < metaRows.length; i++) {
    const [leftCell, rightCell] = metaRows[i];
    drawRect(page, RIGHT_X, my - rowH, HALF_RW, rowH, i === 0 ? HEADER_BG : undefined);
    drawRect(page, RIGHT_X + HALF_RW, my - rowH, HALF_RW, rowH, i === 0 ? HEADER_BG : undefined);
    page.drawText(leftCell[0], { x: RIGHT_X + 6, y: my - 12.5, size: 8.4, font, color: MUTED });
    if (leftCell[1]) page.drawText(safeAscii(leftCell[1]), { x: RIGHT_X + 6, y: my - 27.5, size: 11, font: bold, color: BRAND_DARK });
    page.drawText(rightCell[0], { x: RIGHT_X + HALF_RW + 6, y: my - 12.5, size: 8.4, font, color: MUTED });
    if (rightCell[1]) page.drawText(safeAscii(rightCell[1]), { x: RIGHT_X + HALF_RW + 6, y: my - 27.5, size: 11, font: bold, color: INK });
    my -= rowH;
  }
  drawRect(page, RIGHT_X, META_BOT, RIGHT_W, my - META_BOT);
  page.drawText("Terms of Delivery", { x: RIGHT_X + 6, y: my - 13, size: 8.4, font, color: MUTED });
  if (data.termsOfDelivery) {
    let ty = my - 27;
    for (const ln of wrapText(data.termsOfDelivery, font, 9.2, RIGHT_W - 12)) {
      page.drawText(ln, { x: RIGHT_X + 6, y: ty, size: 9.2, font, color: INK });
      ty -= 11.8;
    }
  }

  // --- SECTION 2: Line Items Table ---
  const cols = [
    { label: "Sl No.", w: 30 },
    { label: "Description of Goods", w: 228 },
    { label: "HSN/SAC", w: 58 },
    { label: "Quantity", w: 46 },
    { label: "Rate", w: 42 },
    { label: "per", w: 26 },
    { label: "Amount", w: 105.28 },
  ];
  const colX: number[] = [];
  let cx = M_L;
  for (const c of cols) {
    colX.push(cx);
    cx += c.w;
  }

  const T_HEAD_H = 27;
  const T_BODY_H = 132;
  const T_TOT_H = 28;
  const tHeadBot = META_BOT - T_HEAD_H;
  const tBodyBot = tHeadBot - T_BODY_H;
  const tTotBot = tBodyBot - T_TOT_H;

  cols.forEach((c, i) => {
    drawRect(page, colX[i], tHeadBot, c.w, T_HEAD_H, HEADER_BG);
    if (i === 0) {
      drawCenter(page, "Sl", colX[i], c.w, META_BOT - 11.5, bold, 8.8, BRAND_DARK);
      drawCenter(page, "No.", colX[i], c.w, META_BOT - 21.5, bold, 8.8, BRAND_DARK);
    } else {
      drawCenter(page, c.label, colX[i], c.w, META_BOT - 17, bold, 9.3, BRAND_DARK);
    }
    drawRect(page, colX[i], tBodyBot, c.w, T_BODY_H);
  });

  // Row 1 item
  const itemY = tHeadBot - 24;
  drawCenter(page, "1", colX[0], cols[0].w, itemY, font, 10.5);
  const descLines = wrapText(data.description, bold, 10.8, cols[1].w - 14);
  descLines.forEach((ln, idx) => {
    page.drawText(ln, { x: colX[1] + 7, y: itemY - idx * 14.5, size: 10.8, font: bold, color: INK });
  });
  drawCenter(page, data.hsnSac, colX[2], cols[2].w, itemY, font, 10.2);
  drawRight(page, formatIndianAmount(data.taxableAmountInr), RIGHT - 7, itemY, bold, 10.8);

  // IGST row
  const igstY = itemY - Math.max(2, descLines.length) * 16 - 18;
  drawRight(page, "IGST", colX[2] - 8, igstY, boldItalic, 10.8);
  drawRight(page, formatIndianAmount(data.igstAmountInr), RIGHT - 7, igstY, bold, 10.8);

  // Total row with crisp vector ₹ comfortably inside Amount column
  cols.forEach((c, i) => {
    drawRect(page, colX[i], tTotBot, c.w, T_TOT_H, TOTAL_BG);
  });
  drawRight(page, "Total", colX[2] - 8, tTotBot + 9.2, bold, 10.5, BRAND_DARK);
  const totalStr = formatIndianAmount(data.totalAmountInr);
  const totalSize = 12.6;
  const totalW = bold.widthOfTextAtSize(totalStr, totalSize);
  const totalX = RIGHT - 7 - totalW;
  drawRight(page, totalStr, RIGHT - 7, tTotBot + 9.2, bold, totalSize, BRAND_DARK);
  drawRupeeGlyph(page, totalX - 10.5, tTotBot + 9.2, 11, 1.1, BRAND_DARK);

  // --- SECTION 3: Amount Chargeable (in words) ---
  const amtWordsLines = wrapText(data.amountInWords, bold, 10.4, W - 16);
  const wordsH = amtWordsLines.length > 1 ? 50 : 40;
  const wordsBot = tTotBot - wordsH;
  drawRect(page, M_L, wordsBot, W, wordsH);
  page.drawText("Amount Chargeable (in words)", { x: M_L + 8, y: tTotBot - 13.5, size: 9, font, color: MUTED });
  drawRight(page, "E. & O.E", RIGHT - 8, tTotBot - 13.5, italic, 9, MUTED);
  amtWordsLines.slice(0, 2).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 8, y: tTotBot - 29.5 - idx * 13.5, size: 10.4, font: bold, color: INK });
  });

  // --- SECTION 4: HSN/SAC Tax Summary ---
  const hsnCols = [
    { w: 201.28 },
    { w: 86 },
    { w: 50 },
    { w: 98 },
    { w: 100 },
  ];
  const hx: number[] = [];
  let hAcc = M_L;
  for (const c of hsnCols) {
    hx.push(hAcc);
    hAcc += c.w;
  }

  const H_HEAD = 31;
  const H_ROW = 21;
  const H_TOT = 21;
  const hHeadBot = wordsBot - H_HEAD;
  const hRowBot = hHeadBot - H_ROW;
  const hTotBot = hRowBot - H_TOT;

  drawRect(page, hx[0], hHeadBot, hsnCols[0].w, H_HEAD, HEADER_BG);
  drawCenter(page, "HSN/SAC", hx[0], hsnCols[0].w, wordsBot - 18.5, bold, 9.5, BRAND_DARK);

  drawRect(page, hx[1], hHeadBot, hsnCols[1].w, H_HEAD, HEADER_BG);
  drawCenter(page, "Taxable", hx[1], hsnCols[1].w, wordsBot - 13, bold, 9.3, BRAND_DARK);
  drawCenter(page, "Value", hx[1], hsnCols[1].w, wordsBot - 24, bold, 9.3, BRAND_DARK);

  drawRect(page, hx[2], wordsBot - 15.5, hsnCols[2].w + hsnCols[3].w, 15.5, HEADER_BG);
  drawCenter(page, "IGST", hx[2], hsnCols[2].w + hsnCols[3].w, wordsBot - 11.2, bold, 9.3, BRAND_DARK);
  drawRect(page, hx[2], hHeadBot, hsnCols[2].w, 15.5, HEADER_BG);
  drawCenter(page, "Rate", hx[2], hsnCols[2].w, hHeadBot + 4.2, bold, 9, BRAND_DARK);
  drawRect(page, hx[3], hHeadBot, hsnCols[3].w, 15.5, HEADER_BG);
  drawCenter(page, "Amount", hx[3], hsnCols[3].w, hHeadBot + 4.2, bold, 9, BRAND_DARK);

  drawRect(page, hx[4], hHeadBot, hsnCols[4].w, H_HEAD, HEADER_BG);
  drawCenter(page, "Total", hx[4], hsnCols[4].w, wordsBot - 13, bold, 9.3, BRAND_DARK);
  drawCenter(page, "Tax Amount", hx[4], hsnCols[4].w, wordsBot - 24, bold, 9.3, BRAND_DARK);

  // Data row
  hsnCols.forEach((c, i) => drawRect(page, hx[i], hRowBot, c.w, H_ROW));
  page.drawText(safeAscii(data.hsnSac), { x: hx[0] + 8, y: hRowBot + 7, size: 9.8, font, color: INK });
  drawRight(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 7, hRowBot + 7, font, 9.8);
  const rateStr = Number.isInteger(data.gstRatePercent) ? `${data.gstRatePercent}%` : `${data.gstRatePercent.toFixed(2)}%`;
  drawRight(page, rateStr, hx[2] + hsnCols[2].w - 7, hRowBot + 7, font, 9.8);
  drawRight(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 7, hRowBot + 7, font, 9.8);
  drawRight(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 7, hRowBot + 7, font, 9.8);

  // Total row
  hsnCols.forEach((c, i) => drawRect(page, hx[i], hTotBot, c.w, H_TOT, TOTAL_BG));
  drawRight(page, "Total", hx[1] - 7, hTotBot + 7, bold, 9.8, BRAND_DARK);
  drawRight(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 7, hTotBot + 7, bold, 9.8);
  drawRight(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 7, hTotBot + 7, bold, 9.8);
  drawRight(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 7, hTotBot + 7, bold, 9.8);

  // --- SECTION 5: Tax Amount (in words) + Declaration + Authorised Signatory ---
  const taxLbl = "Tax Amount (in words) :  ";
  const taxLblW = font.widthOfTextAtSize(taxLbl, 9.4);
  const firstMax = W - 16 - taxLblW;
  const taxRaw = safeAscii(data.taxInWords);
  let taxHead = taxRaw;
  let taxTail: string[] = [];
  if (bold.widthOfTextAtSize(taxRaw, 10) > firstMax) {
    const words = taxRaw.split(/\s+/);
    let acc = "";
    let i = 0;
    while (i < words.length) {
      const cand = acc ? `${acc} ${words[i]}` : words[i];
      if (bold.widthOfTextAtSize(cand, 10) <= firstMax) {
        acc = cand;
        i += 1;
      } else break;
    }
    taxHead = acc;
    taxTail = wrapText(words.slice(i).join(" "), bold, 10, W - 16);
  }
  const taxWordsH = taxTail.length > 0 ? 46 : 32;
  const sigBoxH = 72;
  const taxWordsBot = hTotBot - taxWordsH;
  const footerBot = taxWordsBot - sigBoxH;

  drawRect(page, M_L, taxWordsBot, W, taxWordsH);
  page.drawText(taxLbl, { x: M_L + 8, y: hTotBot - 19, size: 9.4, font, color: MUTED });
  page.drawText(taxHead, { x: M_L + 8 + taxLblW, y: hTotBot - 19, size: 10, font: bold, color: INK });
  taxTail.slice(0, 1).forEach((ln) => {
    page.drawText(ln, { x: M_L + 8, y: hTotBot - 34, size: 10, font: bold, color: INK });
  });

  // Left Declaration box
  drawRect(page, M_L, footerBot, LEFT_W, sigBoxH);
  const declTop = taxWordsBot - 17;
  page.drawText("Declaration", { x: M_L + 8, y: declTop, size: 9.5, font: bold, color: INK });
  page.drawLine({
    start: { x: M_L + 8, y: declTop - 1.5 },
    end: { x: M_L + 8 + bold.widthOfTextAtSize("Declaration", 9.5), y: declTop - 1.5 },
    thickness: 0.6,
    color: INK,
  });
  wrapText(
    "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.",
    font,
    9.4,
    LEFT_W - 18,
  ).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 8, y: declTop - 15.5 - idx * 12.5, size: 9.4, font, color: INK });
  });

  // Right Authorised Signatory box
  drawRect(page, RIGHT_X, footerBot, RIGHT_W, sigBoxH);
  drawRight(page, `for ${data.seller.name}`, RIGHT - 8, taxWordsBot - 17, bold, 9.6, BRAND_DARK);
  drawRight(page, "Authorised Signatory", RIGHT - 8, footerBot + 10, font, 9.5, MUTED);

  // Computer generated note
  drawCenter(page, "This is a Computer Generated Invoice", M_L, W, footerBot - 20, font, 9.2, MUTED);

  return Buffer.from(await doc.save());
}

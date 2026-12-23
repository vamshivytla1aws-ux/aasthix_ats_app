import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type ClientInvoiceParty = {
  name: string;
  addressLines: string[];
  gstin: string;
  stateName: string;
  stateCode: string;
};

export type ClientInvoicePdfData = {
  invoiceNumber: string;
  invoiceDateLabel: string; // e.g. "15-Oct-26"
  description: string; // e.g. "Recruitment Services fee of Ghana Syam for SDE II"
  hsnSac: string; // "998512"
  gstRatePercent: number; // 18
  taxableAmountInr: number;
  igstAmountInr: number;
  totalAmountInr: number;
  amountInWords: string; // "INR ... Paise Only"
  taxInWords: string; // "INR ... paise Only"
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

const BLACK = rgb(0, 0, 0);
const LINE_COLOR = rgb(0.1, 0.1, 0.1);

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

/**
 * Draws a crisp vector Indian Rupee (₹) glyph because pdf-lib's built-in
 * Helvetica WinAnsi font does not contain Unicode U+20B9.
 */
function drawRupeeGlyph(page: PDFPage, x: number, baselineY: number, height: number, thickness: number) {
  const w = height * 0.6;
  const top = baselineY + height * 0.84;
  const mid = baselineY + height * 0.56;
  const curveBottom = baselineY + height * 0.34;
  const bowlRight = x + w * 0.72;
  page.drawLine({ start: { x, y: top }, end: { x: x + w, y: top }, thickness, color: BLACK });
  page.drawLine({ start: { x, y: mid }, end: { x: x + w, y: mid }, thickness, color: BLACK });
  page.drawLine({ start: { x: x + w * 0.48, y: top }, end: { x: bowlRight, y: top - height * 0.14 }, thickness, color: BLACK });
  page.drawLine({ start: { x: bowlRight, y: top - height * 0.14 }, end: { x: bowlRight, y: curveBottom + height * 0.13 }, thickness, color: BLACK });
  page.drawLine({ start: { x: bowlRight, y: curveBottom + height * 0.13 }, end: { x: x + w * 0.45, y: curveBottom }, thickness, color: BLACK });
  page.drawLine({ start: { x: x + w * 0.45, y: curveBottom }, end: { x: x + w * 0.04, y: curveBottom }, thickness, color: BLACK });
  page.drawLine({ start: { x: x + w * 0.06, y: curveBottom }, end: { x: x + w * 0.78, y: baselineY }, thickness, color: BLACK });
  return w + height * 0.24;
}

function drawRightText(page: PDFPage, text: string, rightX: number, y: number, font: PDFFont, size: number) {
  const clean = safeAscii(text);
  const w = font.widthOfTextAtSize(clean, size);
  page.drawText(clean, { x: rightX - w, y, size, font, color: BLACK });
}

function drawCenteredText(page: PDFPage, text: string, leftX: number, width: number, y: number, font: PDFFont, size: number) {
  const clean = safeAscii(text);
  const w = font.widthOfTextAtSize(clean, size);
  page.drawText(clean, { x: leftX + Math.max(0, (width - w) / 2), y, size, font, color: BLACK });
}

function drawBorderedRect(page: PDFPage, x: number, y: number, width: number, height: number, thickness = 0.85) {
  page.drawRectangle({ x, y, width, height, borderColor: LINE_COLOR, borderWidth: thickness });
}

export async function buildClientInvoicePdf(data: ClientInvoicePdfData): Promise<Buffer> {
  const doc = await PDFDocument.create();
  // Helvetica is metric-compatible with Arial used in the Tally B2B/03 sample
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const boldItalic = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  // A4 portrait — proportions matched closely to Tally B2B/03 sample
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const page = doc.addPage([PAGE_W, PAGE_H]);

  const M_L = 36;
  const W = PAGE_W - M_L * 2; // 523.28
  const RIGHT = M_L + W;
  const LEFT_W = 250; // Left Seller/Consignee/Buyer width (~47.8%)
  const RIGHT_X = M_L + LEFT_W;
  const RIGHT_W = W - LEFT_W; // 273.28
  const RIGHT_HALF_W = RIGHT_W / 2;

  // Title sits snug right above top box border (matching sample)
  drawCenteredText(page, "Tax Invoice", M_L, W, PAGE_H - 30, bold, 12.2);

  const TOP_Y = PAGE_H - 34;

  // --- SECTION 1: Seller / Consignee / Buyer vs Right Metadata Grid ---
  const sellerH = 86;
  const consigneeH = 80;
  const buyerH = 92;
  const headerTotalH = sellerH + consigneeH + buyerH; // 258
  const META_BOTTOM_Y = TOP_Y - headerTotalH;

  const drawPartyBlock = (
    topY: number,
    height: number,
    heading: string | null,
    party: ClientInvoiceParty,
  ) => {
    drawBorderedRect(page, M_L, topY - height, LEFT_W, height);
    const padX = M_L + 3.5;
    const maxW = LEFT_W - 6;
    let cy = topY - (heading ? 10 : 12);

    if (heading) {
      page.drawText(heading, { x: padX, y: cy, size: 8.4, font, color: BLACK });
      cy -= 12;
    }

    page.drawText(safeAscii(party.name), { x: padX, y: cy, size: heading ? 9.5 : 9.6, font: bold, color: BLACK });
    cy -= heading ? 11.5 : 11;

    // Fit seller address lines cleanly on single lines matching sample
    const addrSize = heading ? 8.8 : 7.8;
    const addrStep = heading ? 10.6 : 9.8;
    for (const rawLine of party.addressLines || []) {
      const wrapped = wrapText(rawLine, font, addrSize, maxW);
      for (const wl of wrapped) {
        page.drawText(wl, { x: padX, y: cy, size: addrSize, font, color: BLACK });
        cy -= addrStep;
      }
    }

    const metaSize = heading ? 8.8 : 8.5;
    const metaStep = heading ? 10.8 : 10.5;
    const colonX = padX + 74;
    const valX = colonX + 7;

    if (party.gstin) {
      if (heading) {
        page.drawText("GSTIN/UIN", { x: padX, y: cy, size: metaSize, font, color: BLACK });
        page.drawText(":", { x: colonX, y: cy, size: metaSize, font, color: BLACK });
        page.drawText(safeAscii(party.gstin), { x: valX, y: cy, size: metaSize, font, color: BLACK });
      } else {
        page.drawText(`GSTIN/UIN: ${safeAscii(party.gstin)}`, { x: padX, y: cy, size: metaSize, font, color: BLACK });
      }
      cy -= metaStep;
    }
    if (party.stateName) {
      const stateLine = `${safeAscii(party.stateName)}, Code : ${safeAscii(party.stateCode)}`;
      if (heading) {
        page.drawText("State Name", { x: padX, y: cy, size: metaSize, font, color: BLACK });
        page.drawText(":", { x: colonX, y: cy, size: metaSize, font, color: BLACK });
        page.drawText(stateLine, { x: valX, y: cy, size: metaSize, font, color: BLACK });
      } else {
        page.drawText(`State Name : ${stateLine}`, { x: padX, y: cy, size: metaSize, font, color: BLACK });
      }
    }
  };

  drawPartyBlock(TOP_Y, sellerH, null, data.seller);
  drawPartyBlock(TOP_Y - sellerH, consigneeH, "Consignee (Ship to)", data.consignee);
  drawPartyBlock(TOP_Y - sellerH - consigneeH, buyerH, "Buyer (Bill to)", data.buyer);

  // Right metadata rows (6 rows × 26.5pt + Terms of Delivery)
  const metaRows: Array<[[string, string], [string, string]]> = [
    [["Invoice No.", data.invoiceNumber], ["Dated", data.invoiceDateLabel]],
    [["Delivery Note", data.deliveryNote || ""], ["Mode/Terms of Payment", data.paymentTerms || ""]],
    [["Reference No. & Date.", data.referenceNo || ""], ["Other References", data.otherReferences || ""]],
    [["Buyer's Order No.", data.buyerOrderNo || ""], ["Dated", data.buyerOrderDate || ""]],
    [["Dispatch Doc No.", data.dispatchDocNo || ""], ["Delivery Note Date", data.deliveryNoteDate || ""]],
    [["Dispatched through", data.dispatchedThrough || ""], ["Destination", data.destination || ""]],
  ];
  const rowH = 26.5;
  let my = TOP_Y;
  for (const [leftCell, rightCell] of metaRows) {
    drawBorderedRect(page, RIGHT_X, my - rowH, RIGHT_HALF_W, rowH);
    drawBorderedRect(page, RIGHT_X + RIGHT_HALF_W, my - rowH, RIGHT_HALF_W, rowH);
    page.drawText(leftCell[0], { x: RIGHT_X + 3.5, y: my - 10, size: 8.1, font, color: BLACK });
    if (leftCell[1]) {
      page.drawText(safeAscii(leftCell[1]), { x: RIGHT_X + 3.5, y: my - 21.5, size: 9.4, font: bold, color: BLACK });
    }
    page.drawText(rightCell[0], { x: RIGHT_X + RIGHT_HALF_W + 3.5, y: my - 10, size: 8.1, font, color: BLACK });
    if (rightCell[1]) {
      page.drawText(safeAscii(rightCell[1]), {
        x: RIGHT_X + RIGHT_HALF_W + 3.5,
        y: my - 21.5,
        size: 9.4,
        font: bold,
        color: BLACK,
      });
    }
    my -= rowH;
  }
  const termsH = my - META_BOTTOM_Y;
  drawBorderedRect(page, RIGHT_X, META_BOTTOM_Y, RIGHT_W, termsH);
  page.drawText("Terms of Delivery", { x: RIGHT_X + 3.5, y: my - 10.5, size: 8.1, font, color: BLACK });
  if (data.termsOfDelivery) {
    let ty = my - 22;
    for (const ln of wrapText(data.termsOfDelivery, font, 8.2, RIGHT_W - 7)) {
      page.drawText(ln, { x: RIGHT_X + 3.5, y: ty, size: 8.2, font, color: BLACK });
      ty -= 10;
    }
  }

  // --- SECTION 2: Line Items Table ---
  // Column widths matched to Tally B2B/03 proportions (sum = 523.28)
  const cols = [
    { key: "sl", label: "Sl No.", w: 22 },
    { key: "desc", label: "Description of Goods", w: 228 },
    { key: "hsn", label: "HSN/SAC", w: 48 },
    { key: "qty", label: "Quantity", w: 48 },
    { key: "rate", label: "Rate", w: 48 },
    { key: "per", label: "per", w: 29 },
    { key: "amt", label: "Amount", w: 100.28 },
  ];
  const colX: number[] = [];
  let cxAcc = M_L;
  for (const col of cols) {
    colX.push(cxAcc);
    cxAcc += col.w;
  }

  const TABLE_HEADER_H = 24;
  const TABLE_BODY_H = 292;
  const TABLE_TOTAL_H = 18;
  const tableHeaderY = META_BOTTOM_Y;
  const tableBodyTop = tableHeaderY - TABLE_HEADER_H;
  const tableBodyBottom = tableBodyTop - TABLE_BODY_H;
  const tableTotalBottom = tableBodyBottom - TABLE_TOTAL_H;

  // Header cells
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableBodyTop, col.w, TABLE_HEADER_H);
    if (i === 0) {
      drawCenteredText(page, "Sl", colX[i], col.w, tableHeaderY - 9.5, font, 8.1);
      drawCenteredText(page, "No.", colX[i], col.w, tableHeaderY - 19, font, 8.1);
    } else {
      drawCenteredText(page, col.label, colX[i], col.w, tableHeaderY - 13, font, 8.5);
    }
  });

  // Body column outlines
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableBodyBottom, col.w, TABLE_BODY_H);
  });

  // Row 1 contents — 9.9pt Bold wraps "Recruitment Services fee of Ghana Syam for" / "SDE II" just like sample
  const itemY = tableBodyTop - 16;
  drawCenteredText(page, "1", colX[0], cols[0].w, itemY, font, 9.2);
  const descLines = wrapText(data.description, bold, 9.9, cols[1].w - 8);
  descLines.forEach((line, idx) => {
    page.drawText(line, { x: colX[1] + 4, y: itemY - idx * 12.2, size: 9.9, font: bold, color: BLACK });
  });
  page.drawText(safeAscii(data.hsnSac), { x: colX[2] + 3.5, y: itemY, size: 8.9, font, color: BLACK });
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), RIGHT - 4, itemY, bold, 9.9);

  // IGST row inside line items
  const igstY = itemY - Math.max(2, descLines.length) * 18 - 18;
  drawRightText(page, "Igst", colX[2] - 4, igstY, boldItalic, 9.9);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), RIGHT - 4, igstY, bold, 9.9);

  // Total row
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableTotalBottom, col.w, TABLE_TOTAL_H);
  });
  drawRightText(page, "Total", colX[2] - 4, tableTotalBottom + 5, font, 8.9);
  const totalText = formatIndianAmount(data.totalAmountInr);
  const totalW = bold.widthOfTextAtSize(totalText, 10.4);
  const rupeeH = 9.4;
  const rupeeW = rupeeH * 0.6;
  const rupeeStartX = RIGHT - 4 - totalW - rupeeW - 3.5;
  drawRupeeGlyph(page, rupeeStartX, tableTotalBottom + 4.8, rupeeH, 0.95);
  drawRightText(page, totalText, RIGHT - 4, tableTotalBottom + 5, bold, 10.4);

  // --- SECTION 3: Amount Chargeable (in words) ---
  const wordsH = 31;
  const wordsBottom = tableTotalBottom - wordsH;
  drawBorderedRect(page, M_L, wordsBottom, W, wordsH);
  page.drawText("Amount Chargeable (in words)", { x: M_L + 3.5, y: tableTotalBottom - 10, size: 8.6, font, color: BLACK });
  drawRightText(page, "E. & O.E", RIGHT - 3.5, tableTotalBottom - 10, italic, 8.6);
  const amountWordsLines = wrapText(data.amountInWords, bold, 9.7, W - 8);
  amountWordsLines.slice(0, 2).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 3.5, y: tableTotalBottom - 23.5 - idx * 11, size: 9.7, font: bold, color: BLACK });
  });

  // --- SECTION 4: HSN/SAC Tax Summary Table ---
  // Proportions matching sample: wide HSN/SAC col + grouped IGST (Rate | Amount)
  const hsnCols = [
    { key: "hsn", w: 286 },
    { key: "taxable", w: 62 },
    { key: "rate", w: 36 },
    { key: "amt", w: 66 },
    { key: "total", w: 73.28 },
  ];
  const hx: number[] = [];
  let hAcc = M_L;
  for (const c of hsnCols) {
    hx.push(hAcc);
    hAcc += c.w;
  }
  const hsnHeadH = 26;
  const hsnRowH = 14.5;
  const hsnTotalH = 14.5;
  const hsnTop = wordsBottom;
  const hsnHeadBottom = hsnTop - hsnHeadH;
  const hsnRowBottom = hsnHeadBottom - hsnRowH;
  const hsnTotalBottom = hsnRowBottom - hsnTotalH;

  drawBorderedRect(page, hx[0], hsnHeadBottom, hsnCols[0].w, hsnHeadH);
  drawCenteredText(page, "HSN/SAC", hx[0], hsnCols[0].w, hsnTop - 13, font, 8.8);

  drawBorderedRect(page, hx[1], hsnHeadBottom, hsnCols[1].w, hsnHeadH);
  drawCenteredText(page, "Taxable", hx[1], hsnCols[1].w, hsnTop - 10.5, font, 8.6);
  drawCenteredText(page, "Value", hx[1], hsnCols[1].w, hsnTop - 21, font, 8.6);

  drawBorderedRect(page, hx[2], hsnTop - 13, hsnCols[2].w + hsnCols[3].w, 13);
  drawCenteredText(page, "IGST", hx[2], hsnCols[2].w + hsnCols[3].w, hsnTop - 9.8, font, 8.6);
  drawBorderedRect(page, hx[2], hsnHeadBottom, hsnCols[2].w, 13);
  drawCenteredText(page, "Rate", hx[2], hsnCols[2].w, hsnHeadBottom + 3.2, font, 8.4);
  drawBorderedRect(page, hx[3], hsnHeadBottom, hsnCols[3].w, 13);
  drawCenteredText(page, "Amount", hx[3], hsnCols[3].w, hsnHeadBottom + 3.2, font, 8.4);

  drawBorderedRect(page, hx[4], hsnHeadBottom, hsnCols[4].w, hsnHeadH);
  drawCenteredText(page, "Total", hx[4], hsnCols[4].w, hsnTop - 10.5, font, 8.6);
  drawCenteredText(page, "Tax Amount", hx[4], hsnCols[4].w, hsnTop - 21, font, 8.6);

  // HSN data row
  hsnCols.forEach((c, i) => drawBorderedRect(page, hx[i], hsnRowBottom, c.w, hsnRowH));
  page.drawText(safeAscii(data.hsnSac), { x: hx[0] + 3.5, y: hsnRowBottom + 3.8, size: 8.8, font, color: BLACK });
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 3.5, hsnRowBottom + 3.8, font, 8.8);
  const rateStr = Number.isInteger(data.gstRatePercent)
    ? `${data.gstRatePercent}%`
    : `${data.gstRatePercent.toFixed(2)}%`;
  drawRightText(page, rateStr, hx[2] + hsnCols[2].w - 3.5, hsnRowBottom + 3.8, font, 8.8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 3.5, hsnRowBottom + 3.8, font, 8.8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 3.5, hsnRowBottom + 3.8, font, 8.8);

  // HSN total row
  hsnCols.forEach((c, i) => drawBorderedRect(page, hx[i], hsnTotalBottom, c.w, hsnTotalH));
  drawRightText(page, "Total", hx[1] - 3.5, hsnTotalBottom + 3.8, bold, 8.8);
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 3.5, hsnTotalBottom + 3.8, bold, 8.8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 3.5, hsnTotalBottom + 3.8, bold, 8.8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 3.5, hsnTotalBottom + 3.8, bold, 8.8);

  // --- SECTION 5: Tax Amount (in words) + Declaration + Authorised Signatory ---
  const footerTop = hsnTotalBottom;
  const taxWordsH = 34;
  const sigBoxH = 52;
  const footerH = taxWordsH + sigBoxH;
  const footerBottom = footerTop - footerH;

  drawBorderedRect(page, M_L, footerBottom, W, footerH);

  // Tax Amount in words — clean spacing after colon and natural wrap ("Only" onto line 2 matching sample)
  const taxLabel = "Tax Amount (in words) :  ";
  const taxLabelW = font.widthOfTextAtSize(taxLabel, 8.7);
  page.drawText(taxLabel, { x: M_L + 3.5, y: footerTop - 16, size: 8.7, font, color: BLACK });
  const taxValSize = 9.5;
  const firstTaxMax = W - 10 - taxLabelW;
  const taxWordsRaw = safeAscii(data.taxInWords);
  let firstTaxLine = taxWordsRaw;
  let restTaxLines: string[] = [];
  if (bold.widthOfTextAtSize(taxWordsRaw, taxValSize) > firstTaxMax) {
    const words = taxWordsRaw.split(/\s+/);
    let head = "";
    let i = 0;
    while (i < words.length) {
      const next = head ? `${head} ${words[i]}` : words[i];
      if (bold.widthOfTextAtSize(next, taxValSize) <= firstTaxMax) {
        head = next;
        i += 1;
      } else {
        break;
      }
    }
    firstTaxLine = head;
    restTaxLines = wrapText(words.slice(i).join(" "), bold, taxValSize, W - 10);
  }
  page.drawText(firstTaxLine, { x: M_L + 3.5 + taxLabelW, y: footerTop - 16, size: taxValSize, font: bold, color: BLACK });
  restTaxLines.slice(0, 1).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 3.5, y: footerTop - 28.5 - idx * 11, size: taxValSize, font: bold, color: BLACK });
  });

  // Bottom left: Declaration (underlined, 3 crisp lines matching sample)
  const declTopY = footerBottom + sigBoxH - 9;
  page.drawText("Declaration", { x: M_L + 3.5, y: declTopY, size: 8.7, font, color: BLACK });
  const declW = font.widthOfTextAtSize("Declaration", 8.7);
  page.drawLine({
    start: { x: M_L + 3.5, y: declTopY - 1.2 },
    end: { x: M_L + 3.5 + declW, y: declTopY - 1.2 },
    thickness: 0.55,
    color: BLACK,
  });
  const declLines = wrapText(
    "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.",
    font,
    8.7,
    LEFT_W - 10,
  );
  declLines.forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 3.5, y: declTopY - 11.5 - idx * 10.6, size: 8.7, font, color: BLACK });
  });

  // Bottom right: flush Signature box aligned cleanly with Declaration top & outer right edge (no notch!)
  drawBorderedRect(page, RIGHT_X, footerBottom, RIGHT_W, sigBoxH);
  drawRightText(page, `for ${data.seller.name}`, RIGHT - 4, footerBottom + sigBoxH - 12, bold, 8.6);
  drawRightText(page, "Authorised Signatory", RIGHT - 4, footerBottom + 4.5, font, 8.8);

  // Bottom computer-generated note
  drawCenteredText(page, "This is a Computer Generated Invoice", M_L, W, footerBottom - 16, font, 8.8);

  return Buffer.from(await doc.save());
}

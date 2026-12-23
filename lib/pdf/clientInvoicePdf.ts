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
  amountInWords: string; // "INR ... Only"
  taxInWords: string; // "INR ... Only"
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

const BLACK = rgb(0.05, 0.05, 0.06);
const LINE_COLOR = rgb(0.18, 0.18, 0.2);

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
        // Hard-wrap very long token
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
  const w = height * 0.62;
  const top = baselineY + height * 0.86;
  const mid = baselineY + height * 0.57;
  const curveBottom = baselineY + height * 0.34;
  // Top bar
  page.drawLine({ start: { x, y: top }, end: { x: x + w, y: top }, thickness, color: BLACK });
  // Second bar
  page.drawLine({ start: { x, y: mid }, end: { x: x + w, y: mid }, thickness, color: BLACK });
  // Curved right bowl approximated cleanly with short segments
  const bowlRight = x + w * 0.72;
  page.drawLine({ start: { x: x + w * 0.48, y: top }, end: { x: bowlRight, y: top - height * 0.14 }, thickness, color: BLACK });
  page.drawLine({ start: { x: bowlRight, y: top - height * 0.14 }, end: { x: bowlRight, y: curveBottom + height * 0.13 }, thickness, color: BLACK });
  page.drawLine({ start: { x: bowlRight, y: curveBottom + height * 0.13 }, end: { x: x + w * 0.45, y: curveBottom }, thickness, color: BLACK });
  page.drawLine({ start: { x: x + w * 0.45, y: curveBottom }, end: { x: x + w * 0.04, y: curveBottom }, thickness, color: BLACK });
  // Diagonal leg down-right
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

function drawBorderedRect(page: PDFPage, x: number, y: number, width: number, height: number, thickness = 0.7) {
  page.drawRectangle({ x, y, width, height, borderColor: LINE_COLOR, borderWidth: thickness });
}

export async function buildClientInvoicePdf(data: ClientInvoicePdfData): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const boldItalic = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  // A4 portrait matching Tally Tax Invoice (B2B/03)
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const page = doc.addPage([PAGE_W, PAGE_H]);

  const M_L = 36;
  const W = PAGE_W - M_L * 2; // 523.28
  const RIGHT = M_L + W;
  const LEFT_W = W * 0.495; // Left seller/consignee/buyer box
  const RIGHT_X = M_L + LEFT_W;
  const RIGHT_W = W - LEFT_W;
  const RIGHT_HALF_W = RIGHT_W / 2;

  // Title
  drawCenteredText(page, "Tax Invoice", M_L, W, PAGE_H - 34, bold, 12.5);

  // Outer frame top coordinate
  const TOP_Y = PAGE_H - 42;

  // --- SECTION 1: Top Seller + Consignee + Buyer vs Right Metadata Grid ---
  const sellerH = 88;
  const consigneeH = 82;
  const buyerH = 92;
  const headerTotalH = sellerH + consigneeH + buyerH; // 262
  const META_BOTTOM_Y = TOP_Y - headerTotalH;

  // Left boxes
  const drawPartyBlock = (
    topY: number,
    height: number,
    heading: string | null,
    party: ClientInvoiceParty,
  ) => {
    drawBorderedRect(page, M_L, topY - height, LEFT_W, height);
    let cy = topY - 11;
    const padX = M_L + 4;
    const maxW = LEFT_W - 8;
    if (heading) {
      page.drawText(heading, { x: padX, y: cy, size: 7.4, font, color: BLACK });
      cy -= 10.5;
    }
    page.drawText(safeAscii(party.name), { x: padX, y: cy, size: 8.8, font: bold, color: BLACK });
    cy -= 10.5;
    for (const rawLine of party.addressLines || []) {
      const wrapped = wrapText(rawLine, font, 7.6, maxW);
      for (const wl of wrapped) {
        page.drawText(wl, { x: padX, y: cy, size: 7.6, font, color: BLACK });
        cy -= 9.3;
      }
    }
    const labelX = padX;
    const colonX = padX + 56;
    const valX = colonX + 6;
    if (party.gstin) {
      const label = heading ? "GSTIN/UIN" : "GSTIN/UIN:";
      if (heading) {
        page.drawText("GSTIN/UIN", { x: labelX, y: cy, size: 7.6, font, color: BLACK });
        page.drawText(":", { x: colonX, y: cy, size: 7.6, font, color: BLACK });
        page.drawText(safeAscii(party.gstin), { x: valX, y: cy, size: 7.6, font, color: BLACK });
      } else {
        page.drawText(`${label} ${safeAscii(party.gstin)}`, { x: labelX, y: cy, size: 7.6, font, color: BLACK });
      }
      cy -= 9.5;
    }
    if (party.stateName) {
      const stateLine = `${safeAscii(party.stateName)}, Code : ${safeAscii(party.stateCode)}`;
      if (heading) {
        page.drawText("State Name", { x: labelX, y: cy, size: 7.6, font, color: BLACK });
        page.drawText(":", { x: colonX, y: cy, size: 7.6, font, color: BLACK });
        page.drawText(stateLine, { x: valX, y: cy, size: 7.6, font, color: BLACK });
      } else {
        page.drawText(`State Name : ${stateLine}`, { x: labelX, y: cy, size: 7.6, font, color: BLACK });
      }
    }
  };

  drawPartyBlock(TOP_Y, sellerH, null, data.seller);
  drawPartyBlock(TOP_Y - sellerH, consigneeH, "Consignee (Ship to)", data.consignee);
  drawPartyBlock(TOP_Y - sellerH - consigneeH, buyerH, "Buyer (Bill to)", data.buyer);

  // Right metadata rows (6 rows of 26pt + Terms of Delivery occupying remainder)
  const metaRows: Array<[[string, string], [string, string]]> = [
    [["Invoice No.", data.invoiceNumber], ["Dated", data.invoiceDateLabel]],
    [["Delivery Note", data.deliveryNote || ""], ["Mode/Terms of Payment", data.paymentTerms || ""]],
    [["Reference No. & Date.", data.referenceNo || ""], ["Other References", data.otherReferences || ""]],
    [["Buyer's Order No.", data.buyerOrderNo || ""], ["Dated", data.buyerOrderDate || ""]],
    [["Dispatch Doc No.", data.dispatchDocNo || ""], ["Delivery Note Date", data.deliveryNoteDate || ""]],
    [["Dispatched through", data.dispatchedThrough || ""], ["Destination", data.destination || ""]],
  ];
  const rowH = 26;
  let my = TOP_Y;
  for (const [leftCell, rightCell] of metaRows) {
    drawBorderedRect(page, RIGHT_X, my - rowH, RIGHT_HALF_W, rowH);
    drawBorderedRect(page, RIGHT_X + RIGHT_HALF_W, my - rowH, RIGHT_HALF_W, rowH);
    page.drawText(leftCell[0], { x: RIGHT_X + 4, y: my - 9.5, size: 7.1, font, color: BLACK });
    if (leftCell[1]) {
      page.drawText(safeAscii(leftCell[1]), { x: RIGHT_X + 4, y: my - 20.5, size: 8.6, font: bold, color: BLACK });
    }
    page.drawText(rightCell[0], { x: RIGHT_X + RIGHT_HALF_W + 4, y: my - 9.5, size: 7.1, font, color: BLACK });
    if (rightCell[1]) {
      page.drawText(safeAscii(rightCell[1]), {
        x: RIGHT_X + RIGHT_HALF_W + 4,
        y: my - 20.5,
        size: 8.6,
        font: bold,
        color: BLACK,
      });
    }
    my -= rowH;
  }
  // Terms of Delivery box fills remaining height down to META_BOTTOM_Y
  const termsH = my - META_BOTTOM_Y;
  drawBorderedRect(page, RIGHT_X, META_BOTTOM_Y, RIGHT_W, termsH);
  page.drawText("Terms of Delivery", { x: RIGHT_X + 4, y: my - 10, size: 7.1, font, color: BLACK });
  if (data.termsOfDelivery) {
    let ty = my - 21;
    for (const ln of wrapText(data.termsOfDelivery, font, 7.6, RIGHT_W - 8)) {
      page.drawText(ln, { x: RIGHT_X + 4, y: ty, size: 7.6, font, color: BLACK });
      ty -= 9.5;
    }
  }

  // --- SECTION 2: Line Items Table ---
  // Columns: Sl No. | Description of Goods | HSN/SAC | Quantity | Rate | per | Amount
  const cols = [
    { key: "sl", label: "Sl No.", w: 26 },
    { key: "desc", label: "Description of Goods", w: 232.28 },
    { key: "hsn", label: "HSN/SAC", w: 54 },
    { key: "qty", label: "Quantity", w: 46 },
    { key: "rate", label: "Rate", w: 42 },
    { key: "per", label: "per", w: 26 },
    { key: "amt", label: "Amount", w: 97 },
  ];
  const colX: number[] = [];
  let cxAcc = M_L;
  for (const col of cols) {
    colX.push(cxAcc);
    cxAcc += col.w;
  }

  const TABLE_HEADER_H = 22;
  const TABLE_BODY_H = 285;
  const TABLE_TOTAL_H = 18;
  const tableHeaderY = META_BOTTOM_Y;
  const tableBodyTop = tableHeaderY - TABLE_HEADER_H;
  const tableBodyBottom = tableBodyTop - TABLE_BODY_H;
  const tableTotalBottom = tableBodyBottom - TABLE_TOTAL_H;

  // Header cells
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableBodyTop, col.w, TABLE_HEADER_H);
    if (i === 0) {
      drawCenteredText(page, "Sl", colX[i], col.w, tableHeaderY - 9, font, 7.2);
      drawCenteredText(page, "No.", colX[i], col.w, tableHeaderY - 17, font, 7.2);
    } else {
      drawCenteredText(page, col.label, colX[i], col.w, tableHeaderY - 13.5, font, 7.6);
    }
  });

  // Body column outlines (single tall columns matching Tally grid)
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableBodyBottom, col.w, TABLE_BODY_H);
  });

  // Row 1 contents
  let itemY = tableBodyTop - 16;
  drawCenteredText(page, "1", colX[0], cols[0].w, itemY, font, 8.6);
  const descLines = wrapText(data.description, bold, 8.8, cols[1].w - 10);
  descLines.forEach((line, idx) => {
    page.drawText(line, { x: colX[1] + 5, y: itemY - idx * 11, size: 8.8, font: bold, color: BLACK });
  });
  drawCenteredText(page, data.hsnSac, colX[2], cols[2].w, itemY, font, 8.6);
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), RIGHT - 5, itemY, bold, 8.8);

  // IGST row inside line items
  const igstY = itemY - Math.max(2, descLines.length) * 16 - 16;
  drawRightText(page, "Igst", colX[2] - 6, igstY, boldItalic, 8.8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), RIGHT - 5, igstY, bold, 8.8);

  // Total row
  cols.forEach((col, i) => {
    drawBorderedRect(page, colX[i], tableTotalBottom, col.w, TABLE_TOTAL_H);
  });
  drawRightText(page, "Total", colX[2] - 6, tableTotalBottom + 5.5, font, 8.2);
  const totalText = formatIndianAmount(data.totalAmountInr);
  const totalW = bold.widthOfTextAtSize(totalText, 9.2);
  const rupeeW = 9.2 * 0.62;
  const rupeeStartX = RIGHT - 5 - totalW - rupeeW - 3.5;
  drawRupeeGlyph(page, rupeeStartX, tableTotalBottom + 5.2, 8.6, 0.85);
  drawRightText(page, totalText, RIGHT - 5, tableTotalBottom + 5.5, bold, 9.2);

  // --- SECTION 3: Amount Chargeable (in words) ---
  const wordsH = 31;
  const wordsBottom = tableTotalBottom - wordsH;
  drawBorderedRect(page, M_L, wordsBottom, W, wordsH);
  page.drawText("Amount Chargeable (in words)", { x: M_L + 4, y: tableTotalBottom - 9.5, size: 7.4, font, color: BLACK });
  drawRightText(page, "E. & O.E", RIGHT - 4, tableTotalBottom - 9.5, italic, 7.6);
  const amountWordsLines = wrapText(data.amountInWords, bold, 8.6, W - 10);
  amountWordsLines.slice(0, 2).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 4, y: tableTotalBottom - 22 - idx * 10, size: 8.6, font: bold, color: BLACK });
  });

  // --- SECTION 4: HSN/SAC Tax Summary Table ---
  const hsnCols = [
    { key: "hsn", w: 222.28 },
    { key: "taxable", w: 72 },
    { key: "rate", w: 46 },
    { key: "amt", w: 91 },
    { key: "total", w: 92 },
  ];
  const hx: number[] = [];
  let hAcc = M_L;
  for (const c of hsnCols) {
    hx.push(hAcc);
    hAcc += c.w;
  }
  const hsnHeadH = 26;
  const hsnRowH = 15;
  const hsnTotalH = 15;
  const hsnTop = wordsBottom;
  const hsnHeadBottom = hsnTop - hsnHeadH;
  const hsnRowBottom = hsnHeadBottom - hsnRowH;
  const hsnTotalBottom = hsnRowBottom - hsnTotalH;

  // Header
  drawBorderedRect(page, hx[0], hsnHeadBottom, hsnCols[0].w, hsnHeadH);
  drawCenteredText(page, "HSN/SAC", hx[0], hsnCols[0].w, hsnTop - 15, font, 7.8);

  drawBorderedRect(page, hx[1], hsnHeadBottom, hsnCols[1].w, hsnHeadH);
  drawCenteredText(page, "Taxable", hx[1], hsnCols[1].w, hsnTop - 11, font, 7.6);
  drawCenteredText(page, "Value", hx[1], hsnCols[1].w, hsnTop - 20.5, font, 7.6);

  // IGST merged header spanning rate + amount
  drawBorderedRect(page, hx[2], hsnTop - 13, hsnCols[2].w + hsnCols[3].w, 13);
  drawCenteredText(page, "IGST", hx[2], hsnCols[2].w + hsnCols[3].w, hsnTop - 9.5, font, 7.6);
  drawBorderedRect(page, hx[2], hsnHeadBottom, hsnCols[2].w, 13);
  drawCenteredText(page, "Rate", hx[2], hsnCols[2].w, hsnHeadBottom + 3.5, font, 7.4);
  drawBorderedRect(page, hx[3], hsnHeadBottom, hsnCols[3].w, 13);
  drawCenteredText(page, "Amount", hx[3], hsnCols[3].w, hsnHeadBottom + 3.5, font, 7.4);

  drawBorderedRect(page, hx[4], hsnHeadBottom, hsnCols[4].w, hsnHeadH);
  drawCenteredText(page, "Total", hx[4], hsnCols[4].w, hsnTop - 11, font, 7.6);
  drawCenteredText(page, "Tax Amount", hx[4], hsnCols[4].w, hsnTop - 20.5, font, 7.6);

  // HSN data row
  hsnCols.forEach((c, i) => drawBorderedRect(page, hx[i], hsnRowBottom, c.w, hsnRowH));
  page.drawText(safeAscii(data.hsnSac), { x: hx[0] + 4, y: hsnRowBottom + 4.5, size: 8, font, color: BLACK });
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 4, hsnRowBottom + 4.5, font, 8);
  const rateStr = Number.isInteger(data.gstRatePercent)
    ? `${data.gstRatePercent}%`
    : `${data.gstRatePercent.toFixed(2)}%`;
  drawRightText(page, rateStr, hx[2] + hsnCols[2].w - 4, hsnRowBottom + 4.5, font, 8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 4, hsnRowBottom + 4.5, font, 8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 4, hsnRowBottom + 4.5, font, 8);

  // HSN total row
  hsnCols.forEach((c, i) => drawBorderedRect(page, hx[i], hsnTotalBottom, c.w, hsnTotalH));
  drawRightText(page, "Total", hx[1] - 4, hsnTotalBottom + 4.2, bold, 8);
  drawRightText(page, formatIndianAmount(data.taxableAmountInr), hx[1] + hsnCols[1].w - 4, hsnTotalBottom + 4.2, bold, 8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[3] + hsnCols[3].w - 4, hsnTotalBottom + 4.2, bold, 8);
  drawRightText(page, formatIndianAmount(data.igstAmountInr), hx[4] + hsnCols[4].w - 4, hsnTotalBottom + 4.2, bold, 8);

  // --- SECTION 5: Tax Amount (in words) + Declaration + Authorised Signatory ---
  const footerTop = hsnTotalBottom;
  const taxWordsH = 30;
  const sigBoxH = 54;
  const footerH = taxWordsH + sigBoxH;
  const footerBottom = footerTop - footerH;

  drawBorderedRect(page, M_L, footerBottom, W, footerH);

  // Tax Amount in words spanning top of footer box
  const taxLabel = "Tax Amount (in words) : ";
  const taxLabelW = font.widthOfTextAtSize(taxLabel, 7.8);
  page.drawText(taxLabel, { x: M_L + 4, y: footerTop - 13, size: 7.8, font, color: BLACK });
  const firstTaxMax = W - 12 - taxLabelW;
  const taxWordsRaw = safeAscii(data.taxInWords);
  let firstTaxLine = taxWordsRaw;
  let restTaxLines: string[] = [];
  if (bold.widthOfTextAtSize(taxWordsRaw, 8.2) > firstTaxMax) {
    const words = taxWordsRaw.split(/\s+/);
    let head = "";
    let i = 0;
    while (i < words.length) {
      const next = head ? `${head} ${words[i]}` : words[i];
      if (bold.widthOfTextAtSize(next, 8.2) <= firstTaxMax) {
        head = next;
        i += 1;
      } else {
        break;
      }
    }
    firstTaxLine = head;
    restTaxLines = wrapText(words.slice(i).join(" "), bold, 8.2, W - 12);
  }
  page.drawText(firstTaxLine, { x: M_L + 4 + taxLabelW, y: footerTop - 13, size: 8.2, font: bold, color: BLACK });
  restTaxLines.slice(0, 1).forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 4, y: footerTop - 24 - idx * 10, size: 8.2, font: bold, color: BLACK });
  });

  // Left: Declaration (no outer border overwrite, subtle text only matching Tally)
  const declTopY = footerTop - taxWordsH - 4;
  page.drawText("Declaration", { x: M_L + 4, y: declTopY, size: 7.4, font, color: BLACK });
  const declW = font.widthOfTextAtSize("Declaration", 7.4);
  page.drawLine({
    start: { x: M_L + 4, y: declTopY - 1.2 },
    end: { x: M_L + 4 + declW, y: declTopY - 1.2 },
    thickness: 0.5,
    color: BLACK,
  });
  const declLines = wrapText(
    "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.",
    font,
    7.4,
    LEFT_W - 10,
  );
  declLines.forEach((ln, idx) => {
    page.drawText(ln, { x: M_L + 4, y: declTopY - 11 - idx * 9.5, size: 7.4, font, color: BLACK });
  });

  // Right: Signature box inside bottom-right
  const sigW = RIGHT_W;
  drawBorderedRect(page, RIGHT_X, footerBottom, sigW, sigBoxH - 4);
  drawRightText(page, `for ${data.seller.name}`, RIGHT - 5, footerBottom + sigBoxH - 16, bold, 7.6);
  drawRightText(page, "Authorised Signatory", RIGHT - 5, footerBottom + 6, font, 7.8);

  // Bottom computer-generated note
  drawCenteredText(page, "This is a Computer Generated Invoice", M_L, W, footerBottom - 15, font, 7.6);

  return Buffer.from(await doc.save());
}

import { NextResponse } from "next/server";
import { buildPartnerStatement, getWorkspace } from "@/lib/finance/service";
import { requirePermission } from "@/lib/rbac";
import type { FinanceRangeInput } from "@/lib/finance/types";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { csvSafeCell, parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

function safeFilenameSlug(value: string) {
  return String(value || "partner").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "partner";
}

export async function GET(request: Request) {
  const access = await requirePermission("finance.view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const url = new URL(request.url);
    const partnerId = parsePositiveInt(url.searchParams.get("partnerId"));
    if (!partnerId) return NextResponse.json({ error: "Valid partnerId is required" }, { status: 400, headers: NO_STORE_HEADERS });
    const range: FinanceRangeInput = {
      preset: (url.searchParams.get("preset") as FinanceRangeInput["preset"]) ?? "full",
      month: url.searchParams.get("month") ?? undefined,
      year: url.searchParams.get("year") ?? undefined,
      from: url.searchParams.get("from") ?? undefined,
      to: url.searchParams.get("to") ?? undefined,
    };
    const workspace = await getWorkspace();
    const summary = await buildPartnerStatement(workspace.id, partnerId, range);
    const exportType = url.searchParams.get("export");
    const slug = safeFilenameSlug(summary.partnerName);
    if (exportType === "csv") {
      const lines = [
        "Date,Narration,Category,Invested,Running Balance",
        ...summary.rows.map((row) =>
          [
            csvSafeCell(row.date),
            csvSafeCell(row.narration),
            csvSafeCell(row.category),
            (row.investedMinor / 100).toFixed(2),
            (row.runningBalanceMinor / 100).toFixed(2),
          ].join(","),
        ),
      ];
      return new NextResponse(lines.join("\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="partner-${slug}-statement.csv"`,
          ...NO_STORE_HEADERS,
        },
      });
    }
    if (exportType === "pdf") {
      const pdf = await PDFDocument.create();
      let page = pdf.addPage([842, 595]);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      const drawHeader = () => {
        let headerY = 560;
        page.drawText(`Partner Investment Statement - ${summary.partnerName}`, { x: 32, y: headerY, size: 15, font: bold });
        headerY -= 20;
        page.drawText(`Rows: ${summary.rowCount}   Total invested (INR): ${(summary.totalInvestedMinor / 100).toFixed(2)}`, { x: 32, y: headerY, size: 10, font });
        headerY -= 22;
        page.drawRectangle({ x: 32, y: headerY - 4, width: 778, height: 18, color: rgb(0.94, 0.96, 1) });
        page.drawText("Date", { x: 36, y: headerY, size: 9, font: bold });
        page.drawText("Narration", { x: 112, y: headerY, size: 9, font: bold });
        page.drawText("Category", { x: 458, y: headerY, size: 9, font: bold });
        page.drawText("Invested (INR)", { x: 600, y: headerY, size: 9, font: bold });
        page.drawText("Running (INR)", { x: 706, y: headerY, size: 9, font: bold });
        return headerY - 18;
      };
      let y = drawHeader();
      for (const row of summary.rows) {
        if (y < 40) {
          page = pdf.addPage([842, 595]);
          y = drawHeader();
        }
        page.drawText(row.date, { x: 36, y, size: 8, font });
        page.drawText(row.narration.slice(0, 52), { x: 112, y, size: 8, font });
        page.drawText(row.category.slice(0, 18), { x: 458, y, size: 8, font });
        page.drawText((row.investedMinor / 100).toFixed(2), { x: 600, y, size: 8, font });
        page.drawText((row.runningBalanceMinor / 100).toFixed(2), { x: 706, y, size: 8, font });
        y -= 14;
      }
      const bytes = await pdf.save();
      return new NextResponse(Buffer.from(bytes), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="partner-${slug}-statement.pdf"`,
          ...NO_STORE_HEADERS,
        },
      });
    }
    return NextResponse.json({ summary }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/partner-accounts", error);
    return NextResponse.json({ error: "Failed to load partner statement." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

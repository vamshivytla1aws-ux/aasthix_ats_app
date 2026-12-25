import { NextResponse } from "next/server";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { toCsv } from "@/lib/hrms/csv";
import { FinanceError, type readBooks } from "./books";

const rupees = (amount: number) => (amount / 100).toFixed(2);
function safeCell(value: unknown) {
  const text = String(value ?? "");
  return /^[=+@\-\t\r]/.test(text) ? "'" + text : text;
}
export async function exportBookReport(
  data: Awaited<ReturnType<typeof readBooks>>,
  params: URLSearchParams,
) {
  if (!data.initialized || !data.accounts || !data.partners || !data.totals)
    throw new FinanceError("Initialize bookkeeping first.");
  let rows: Array<Record<string, string | number>> = [];
  const report = params.get("report") || "ledger";
  if (report === "original-history" && params.get("export") === "json") {
    if (!data.config.settings?.originalHistoryImport)
      throw new FinanceError("Import the original history first.", 409);
    return NextResponse.json(
      [...data.reviews]
        .sort((a, b) => Number(a.source_id) - Number(b.source_id))
        .map((review) => review.original),
      {
        headers: {
          "Content-Disposition":
            'attachment; filename="finance-original-history.json"',
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  const partner = data.partners.find(
    (p) => p.id === Number(params.get("partnerId")),
  );
  if (report === "partner") {
    if (!partner) throw new FinanceError("Select a partner.");
    rows = [
      {
        Date: data.range.from,
        Description: "Opening balance",
        Account: partner.name,
        Debit: "0.00",
        Credit: "0.00",
        Balance: rupees(partner.openingMinor),
      },
      ...partner.rows.map((l) => ({
        Date: l.voucher_date,
        Description: l.narration,
        Account: l.account_name,
        Debit: rupees(l.debitMinor),
        Credit: rupees(l.creditMinor),
        Balance: rupees(l.runningMinor),
      })),
    ];
  } else if (report === "annual") {
    rows = data.partners.flatMap((p) =>
      Array.from(
        new Set([
          ...p.annual.map((a) => a.year),
          ...p.legacyAnnual.map((a) => a.year),
        ]),
      )
        .sort()
        .map((year) => {
          const a = p.annual.find((row) => row.year === year);
          return {
            Partner: p.name,
            Year: year,
            OriginalLabelledInvestment: rupees(
              p.legacyAnnual.find((row) => row.year === year)?.amountMinor || 0,
            ),
            ReviewedCapital: rupees(a?.capitalMinor || 0),
            ReviewedLoans: rupees(a?.loansMinor || 0),
            ReviewedPersonallyPaid: rupees(a?.personallyPaidMinor || 0),
            ReviewedReturned: rupees(a?.returnsMinor || 0),
          };
        }),
    );
  } else if (report === "company-yearly") {
    if (!data.config.settings?.originalHistoryImport)
      throw new FinanceError("Import the original history first.", 409);
    rows = data.originalBankAnnual.map((year) => ({
      FinancialYear: year.year,
      RecordedOpeningBalance: rupees(year.openingMinor),
      CompanyCredits: rupees(year.creditsMinor),
      CompanyDebits: rupees(year.debitsMinor),
      RecordedClosingBalance: rupees(year.closingMinor),
    }));
  } else if (
    report === "trial" ||
    report === "balance" ||
    report === "profit"
  ) {
    const accounts = data.accounts.filter(
      (a) =>
        report === "trial" ||
        (report === "profit"
          ? ["income", "expense"].includes(a.account_type)
          : ["asset", "liability", "equity"].includes(a.account_type)),
    );
    rows = accounts.map((a) => ({
      Code: a.code,
      Account: a.name,
      Type: a.account_type,
      Opening: report === "profit" ? "" : rupees(a.openingMinor),
      Debit: rupees(a.debitMinor),
      Credit: rupees(a.creditMinor),
      Closing: rupees(
        report === "profit" ? a.debitMinor - a.creditMinor : a.closingMinor,
      ),
    }));
    if (report === "balance")
      rows.push({
        Code: "RETAINED",
        Account: "Accumulated earnings",
        Type: "equity",
        Opening: "",
        Debit: "",
        Credit: "",
        Closing: rupees(-data.totals.retainedMinor),
      });
  } else if (report === "ageing") {
    rows = data.documents.map((d) => ({
      Type: d.kind,
      Number: d.number,
      Counterparty: d.counterparty,
      Due: d.due_date,
      Amount: rupees(Number(d.amount_minor)),
      Settled: rupees(Number(d.settled_minor)),
      Outstanding: rupees(d.outstandingMinor),
      Overdue: d.overdue ? "Yes" : "No",
      DaysPastDue: d.daysPastDue,
    }));
  } else if (report === "tax") {
    rows = data.lines
      .filter((l) =>
        ["TDS_IN", "TDS_OUT", "GST_IN", "GST_OUT"].includes(l.code),
      )
      .map((l) => ({
        Type: l.kind,
        Date: l.voucher_date,
        Reference: l.reference,
        Description: l.narration,
        Account: l.account_name,
        Debit: rupees(l.debitMinor),
        Credit: rupees(l.creditMinor),
      }));
  } else if (report === "reconciliation") {
    rows = data.reviews.map((r) => ({
      Source: r.source_id,
      OriginalDate: r.original.tx_date,
      Description: r.original.description,
      Amount: rupees(Number(r.original.total_minor)),
      Status: r.voucher_id ? "Classified" : "Needs review",
      Voucher: r.voucher_id || "",
      Note: r.resolution_note || r.reason,
    }));
  } else if (report === "ledger" || report === "cash") {
    rows = data.lines
      .filter((l) => report !== "cash" || l.is_bank)
      .filter(
        (l) =>
          report !== "ledger" ||
          ((!params.get("accountId") ||
            String(l.account_id) === params.get("accountId")) &&
            (!params.get("search") ||
              [l.narration, l.reference, l.account_name, l.voucherId]
                .join(" ")
                .toLowerCase()
                .includes(params.get("search")!.toLowerCase()))),
      )
      .map((l) => ({
        Voucher: l.voucherId,
        Date: l.voucher_date,
        Description: l.narration,
        Reference: l.reference,
        Account: l.account_name,
        Debit: rupees(l.debitMinor),
        Credit: rupees(l.creditMinor),
      }));
  } else throw new FinanceError("Choose a report.");
  const filename = `finance-${report}-${data.range.from}-${data.range.to}`;
  if (params.get("export") === "csv")
    return new NextResponse(
      toCsv(
        rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [k, safeCell(v)]),
          ),
        ),
      ),
      {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}.csv"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  if (params.get("export") !== "pdf")
    throw new FinanceError("Choose CSV or PDF.");
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica),
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([842, 595]),
    y = 555,
    pageNumber = 1;
  const clean = (s: string) => s.replace(/[^\x20-\x7E]/g, " ");
  const header = () => {
    page.drawText(clean(`Finance ${report} · ${data.range.label}`), {
      x: 30,
      y: 565,
      font: bold,
      size: 12,
    });
    page.drawText(
      report === "company-yearly"
        ? "Original company account entries"
        : data.provisional
          ? "PROVISIONAL - historical classifications outstanding"
          : "Bookkeeping report",
      { x: 30, y: 548, font, size: 9 },
    );
    page.drawText(`Page ${pageNumber}`, { x: 752, y: 20, font, size: 8 });
    y = 528;
  };
  header();
  // Wrap each complete field across pages instead of truncating long statements.
  for (const row of rows) {
    const text = clean(
      Object.entries(row)
        .map(([key, value]) => `${key} = ${value}`)
        .join(" | "),
    );
    const words = text.split(" ");
    let line = "";
    for (const word of words) {
      const chunks = word.match(/.{1,100}/g) || [""];
      for (const chunk of chunks) {
        if (font.widthOfTextAtSize(line + chunk, 8) > 780) {
          if (y < 42) {
            page = pdf.addPage([842, 595]);
            pageNumber++;
            header();
          }
          page.drawText(line, { x: 30, y, font, size: 8 });
          y -= 12;
          line = "";
        }
        line += chunk + " ";
      }
    }
    if (y < 42) {
      page = pdf.addPage([842, 595]);
      pageNumber++;
      header();
    }
    page.drawText(line, { x: 30, y, font, size: 8 });
    y -= 18;
  }
  if (!rows.length)
    page.drawText("No entries for this report.", { x: 30, y, font, size: 10 });
  return new NextResponse(Buffer.from(await pdf.save()), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

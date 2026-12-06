import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { employerCostLabels } from "./ctcTypes";
export async function buildCtcPdf(
  employeeName: string,
  employeeCode: string,
  month: string,
  ctc: Record<string, any>,
) {
  const doc = await PDFDocument.create(),
    font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]),
    y = 795;
  const line = (text: string, strong = false) => {
    if (y < 55) {
      page = doc.addPage([595, 842]);
      y = 795;
    }
    const clean = text.replace(/[^\x20-\x7E]/g, " ");
    for (let start = 0; start < clean.length || start === 0; start += 95) {
      if (y < 55) {
        page = doc.addPage([595, 842]);
        y = 795;
      }
      page.drawText(clean.slice(start, start + 95), {
        x: 40,
        y,
        size: 10,
        font: strong ? bold : font,
        color: rgb(0.1, 0.2, 0.22),
      });
      y -= 18;
    }
  };
  const amount = (v: number) =>
    "INR " +
    Number(v || 0).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  line("AASTHIX TALENT - APPROVED CTC BREAKUP", true);
  line(employeeName + " | " + employeeCode, true);
  line("Effective month: " + month);
  line("Annual agreed company budget: " + amount(ctc.ctcAnnual), true);
  line("Original input: " + ctc.basis + " - " + amount(ctc.amount));
  line("");
  const q = ctc.quote,
    c = q.cost;
  line("MONTHLY CASH EARNINGS", true);
  for (const [label, value] of [
    ["Basic Salary", c.basic],
    ["HRA", c.hra],
    ["Remaining Allowance", c.allowance],
    ["Cash gross", ctc.grossMonthly],
  ])
    line(label + ": " + amount(Number(value)));
  line("");
  line("MONTHLY EMPLOYER COSTS / PROVISIONS", true);
  for (const [key, value] of Object.entries(c.benefits))
    line((employerCostLabels[key] || key) + ": " + amount(Number(value)));
  line("Total employer costs: " + amount(c.totalEmployer));
  line("Budget rounding reserve, annual: " + amount(q.budgetRoundingReserve));
  line("");
  line("ESTIMATED EMPLOYEE DEDUCTIONS FOR THE SELECTED MONTH", true);
  line("Employee PF: " + amount(c.employeePf));
  line("Employee ESI: " + amount(c.employeeEsi));
  line("Professional tax: " + amount(c.professionalTax));
  line("Selected regime TDS: " + amount(q.selected.monthlyTds));
  line("Estimated take-home: " + amount(q.selected.net), true);
  line("");
  line("TAX REGIME COMPARISON", true);
  for (const [regime, tax] of Object.entries(q.comparison) as [string, any][])
    line(
      regime +
        ": projected annual tax " +
        amount(tax.annualTax) +
        "; month take-home " +
        amount(tax.net),
    );
  line("");
  for (const note of q.assumptions || []) line(note);
  line("This CTC statement is not a payslip or proof of payment.");
  line(
    "Tax and statutory deductions depend on approved facts and the salary month.",
  );
  return Buffer.from(await doc.save());
}

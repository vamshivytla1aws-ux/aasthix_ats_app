import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PDFExtract } from "pdf.js-extract";

const state = vi.hoisted(() => ({
  db: null as any,
  access: { user_id: 1, role: "admin", email: "admin@example.test", access_scope: "all", permissions: {} as Record<string, boolean> },
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  let txQueue = Promise.resolve();
  return {
    query,
    pool: {
      connect: async () => {
        let releaseTx!: () => void;
        const prev = txQueue;
        txQueue = new Promise<void>((resolve) => {
          releaseTx = resolve;
        });
        await prev;
        let released = false;
        return {
          query,
          release() {
            if (!released) {
              released = true;
              releaseTx();
            }
          },
        };
      },
    },
  };
});

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
  requireAdmin: async () =>
    state.access.role === "admin" || state.access.role === "workspace_owner"
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

import { calculateClientInvoice, suggestedPreDojAbsentDays, formatTallyDate } from "@/lib/hrms/clientInvoices";
import { GET as listInvoicesApi, POST as createInvoiceApi } from "@/app/api/hrms/invoices/route";
import { POST as createProfileApi, PATCH as patchProfileApi } from "@/app/api/hrms/invoices/profiles/route";
import { GET as downloadInvoiceApi } from "@/app/api/hrms/invoices/[id]/download/route";
import { DELETE as deleteInvoiceApi } from "@/app/api/hrms/invoices/[id]/route";

function reqJson(method: string, body: unknown, url = "http://localhost/api/hrms/invoices") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("HRMS admin-only Client Invoices", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, role TEXT NOT NULL DEFAULT 'admin');
      CREATE TABLE app_audit_events (id SERIAL PRIMARY KEY, actor_user_id INTEGER, action TEXT, metadata JSONB, created_at TIMESTAMPTZ DEFAULT NOW());
    `);
    await state.db.exec(await readFile("migrations/0131_hrms_client_invoices.sql", "utf8"));
  }, 30_000);

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(async () => {
    await state.db.exec("TRUNCATE hrms_client_invoices, app_audit_events RESTART IDENTITY CASCADE");
    await state.db.query("INSERT INTO users (full_name, email, role) VALUES ('Admin User', 'admin@example.test', 'admin') ON CONFLICT (email) DO NOTHING");
    state.access = { user_id: 1, role: "admin", email: "admin@example.test", access_scope: "all", permissions: {} };
  });

  it("matches Ghana Syam sample B2B/03 exact math and INR words", () => {
    const calc = calculateClientInvoice({
      monthlyBillingInr: 185277.52,
      year: 2026,
      month: 9,
      absentDays: 0,
      gstRatePercent: 18,
    });
    expect(calc.taxableAmountInr).toBe(185277.52);
    expect(calc.igstAmountInr).toBe(33349.95);
    expect(calc.totalAmountInr).toBe(218627.47);
    expect(calc.amountInWords).toBe("INR Two Lakh Eighteen Thousand Six Hundred Twenty Seven and Forty Seven Paise Only");
    expect(calc.taxInWords).toBe("INR Thirty Three Thousand Three Hundred Forty Nine and Ninety Five paise Only");
    expect(formatTallyDate("2026-10-15")).toBe("15-Oct-26");
  });

  it("prorates Manasa and Sreenu for Dec 2026 (7 pre-DOJ days absent -> 24 worked days) and supports half days", () => {
    expect(suggestedPreDojAbsentDays("2026-12-08", 2026, 12)).toBe(7);
    expect(suggestedPreDojAbsentDays("2026-12-08", 2027, 1)).toBe(0);

    const manasa = calculateClientInvoice({ monthlyBillingInr: 108334, year: 2026, month: 12, absentDays: 7 });
    expect(manasa).toMatchObject({ daysInMonth: 31, workedDays: 24, taxableAmountInr: 83871.48, igstAmountInr: 15096.87, totalAmountInr: 98968.35 });

    const sreenu = calculateClientInvoice({ monthlyBillingInr: 166667, year: 2026, month: 12, absentDays: 7 });
    expect(sreenu).toMatchObject({ daysInMonth: 31, workedDays: 24, taxableAmountInr: 129032.52, igstAmountInr: 23225.85, totalAmountInr: 152258.37 });

    const halfDay = calculateClientInvoice({ monthlyBillingInr: 100000, year: 2026, month: 11, absentDays: 0.5 });
    expect(halfDay.workedDays).toBe(29.5);
    expect(halfDay.taxableAmountInr).toBe(98333.33);
  });

  it("enforces strict admin-only RBAC across every invoice endpoint", async () => {
    for (const deniedRole of ["hr", "manager", "hiring_manager", "recruiter", "coordinator", "employee"]) {
      state.access = { user_id: 2, role: deniedRole, email: `${deniedRole}@example.test`, access_scope: "own", permissions: { "salary.manage": true, "payroll.run": true } };
      expect((await listInvoicesApi(new Request("http://localhost/api/hrms/invoices"))).status).toBe(403);
      expect((await createInvoiceApi(reqJson("POST", { profileId: 1, month: 12, year: 2026, absentDays: 0 }))).status).toBe(403);
      expect((await createProfileApi(reqJson("POST", { full_name: "X", monthly_billing_inr: 1000 }))).status).toBe(403);
      expect((await patchProfileApi(reqJson("PATCH", { id: 1, monthly_billing_inr: 1000 }))).status).toBe(403);
      expect((await downloadInvoiceApi(new Request("http://localhost/api/hrms/invoices/1/download"), { params: { id: "1" } })).status).toBe(403);
      expect((await deleteInvoiceApi(new Request("http://localhost/api/hrms/invoices/1"), { params: { id: "1" } })).status).toBe(403);
    }
  });

  it("generates exact Tally-format PDFs, blocks duplicates, never leaks bank/PAN onto PDF, and preserves historical PDFs", async () => {
    const listRes = await listInvoicesApi(new Request("http://localhost/api/hrms/invoices"));
    expect(listRes.status).toBe(200);
    const { profiles, nextInvoiceNumber } = await listRes.json();
    expect(profiles).toHaveLength(3);
    expect(nextInvoiceNumber).toBe("B2B/07");

    // Store private dummy bank/PAN on Manasa's profile and verify it is masked and excluded from PDF
    const manasa = profiles.find((p: any) => p.full_name === "Manasa Mandri");
    const updRes = await patchProfileApi(
      reqJson("PATCH", { id: manasa.id, account_number: "999988887777", pan: "ABCDE9999Z", bank_name: "Axis Bank" }),
    );
    expect(updRes.status).toBe(200);

    const maskedList = await (await listInvoicesApi(new Request("http://localhost/api/hrms/invoices"))).json();
    const maskedManasa = maskedList.profiles.find((p: any) => p.id === manasa.id);
    expect(maskedManasa.account_number_masked).toBe("••••7777");
    expect(maskedManasa.account_number).toBeUndefined();

    // Generate Ghana Syam invoice using updated monthly billing (1,91,666.66 + 18% IGST = 2,26,166.66)
    const syam = profiles.find((p: any) => p.full_name === "Ghana Syam");
    expect(syam.monthly_billing_inr).toBe(191666.66);
    const syamRes = await createInvoiceApi(
      reqJson("POST", { profileId: syam.id, month: 9, year: 2026, absentDays: 0, invoiceNumber: "B2B/03", invoiceDate: "2026-10-15" }),
    );
    expect(syamRes.status).toBe(201);
    const { invoice: syamInv } = await syamRes.json();
    expect(syamInv.taxable_amount_inr).toBe(191666.66);
    expect(syamInv.igst_amount_inr).toBe(34500);
    expect(syamInv.total_amount_inr).toBe(226166.66);

    // Duplicate period blocked
    expect((await createInvoiceApi(reqJson("POST", { profileId: syam.id, month: 9, year: 2026, absentDays: 0 }))).status).toBe(409);

    // Generate Manasa Dec 2026 invoice
    const manasaRes = await createInvoiceApi(
      reqJson("POST", { profileId: manasa.id, month: 12, year: 2026, absentDays: 7, invoiceDate: "2027-01-15" }),
    );
    expect(manasaRes.status).toBe(201);
    const { invoice: manasaInv } = await manasaRes.json();
    expect(manasaInv.invoice_number).toBe("B2B/07");

    // Download & extract PDF text
    const syamPdf = Buffer.from(
      await (await downloadInvoiceApi(new Request(`http://localhost/api/hrms/invoices/${syamInv.id}/download`), { params: { id: String(syamInv.id) } })).arrayBuffer(),
    );
    expect(syamPdf.subarray(0, 4).toString()).toBe("%PDF");
    const syamText = (await new PDFExtract().extractBuffer(syamPdf, {})).pages
      .flatMap((p) => p.content.map((c) => c.str))
      .join(" ");
    expect(syamText).toContain("AASTHIX TALENT PRIVATE LIMITED");
    expect(syamText).toContain("36ABBCA5373P1Z7");
    expect(syamText).toContain("QUAZYNIX TECH PRIVATE LIMITED");
    expect(syamText).toContain("29AABCQ0246N1Z6");
    expect(syamText).toContain("998512");
    expect(syamText).toContain("1,91,666.66");
    expect(syamText).toContain("34,500.00");
    expect(syamText).toContain("2,26,166.66");
    expect(syamText).toContain("15-Oct-26");

    const manasaPdf = Buffer.from(
      await (await downloadInvoiceApi(new Request(`http://localhost/api/hrms/invoices/${manasaInv.id}/download`), { params: { id: String(manasaInv.id) } })).arrayBuffer(),
    );
    const manasaText = (await new PDFExtract().extractBuffer(manasaPdf, {})).pages
      .flatMap((p) => p.content.map((c) => c.str))
      .join(" ");
    expect(manasaText).toContain("98,968.35");
    expect(manasaText).not.toContain("999988887777");
    expect(manasaText).not.toContain("ABCDE9999Z");

    // Updating profile later does NOT alter stored historical PDF
    await patchProfileApi(reqJson("PATCH", { id: syam.id, monthly_billing_inr: 250000 }));
    const syamPdfAgain = Buffer.from(
      await (await downloadInvoiceApi(new Request(`http://localhost/api/hrms/invoices/${syamInv.id}/download`), { params: { id: String(syamInv.id) } })).arrayBuffer(),
    );
    expect(syamPdfAgain).toEqual(syamPdf);

    // Delete works for admin
    expect((await deleteInvoiceApi(new Request(`http://localhost/api/hrms/invoices/${manasaInv.id}`), { params: { id: String(manasaInv.id) } })).status).toBe(200);
  });
});

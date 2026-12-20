import { beforeAll, afterAll, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    role: "workspace_owner",
    user_id: 1,
    permissions: { "finance.view": true, "finance.manage": true } as Record<
      string,
      boolean
    >,
  },
}));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return {
      rows: result.rows,
      rowCount: result.rows.length || result.affectedRows || 0,
    };
  };
  return { query, pool: { connect: async () => ({ query, release() {} }) } };
});
vi.mock("@/lib/rbac", () => ({
  requirePermission: async (key: string) =>
    state.access.permissions[key]
      ? { ok: true, access: state.access }
      : { ok: false, status: 403, error: "Forbidden" },
}));
import {
  initializeBooks,
  bookTransaction,
  postEntry,
  readBooks,
  reverseVoucher,
  createBill,
  settleBill,
  recordBillAdvance,
  reverseSettlement,
  refundBillAdvance,
} from "@/lib/finance/books";
import { POST, GET } from "@/app/api/finance/books/route";
import { exportBookBackup, restoreBookBackup } from "@/lib/finance/backup";
import {
  importStatement,
  matchStatement,
  reconcileBank,
} from "@/lib/finance/bank";
import { exportBookReport } from "@/lib/finance/reports";
const period = new URLSearchParams({ preset: "financial_year", year: "2026" });
const body = (input: unknown) =>
  new Request("http://localhost/api/finance/books", {
    method: "POST",
    body: JSON.stringify(input),
  });
const entry = (extra = {}) => ({
  template: "capital",
  partnerId: 1,
  bankAccountId: 1,
  date: "2026-05-01",
  amountMinor: 100000,
  narration: "Sample capital",
  idempotencyKey: crypto.randomUUID(),
  ...extra,
});
const api = (extra: Record<string, unknown>) =>
  POST(body({ idempotencyKey: crypto.randomUUID(), ...extra }));
beforeAll(async () => {
  state.db = new PGlite();
  await state.db.exec(
    "CREATE TABLE users(id BIGSERIAL PRIMARY KEY,full_name TEXT); INSERT INTO users VALUES(1,'Sample Finance');",
  );
  await state.db.exec(
    await readFile("migrations/0085_finance_module.sql", "utf8"),
  );
  await state.db.exec(
    await readFile("migrations/0112_finance_books.sql", "utf8"),
  );
  await state.db.exec(
    await readFile(
      "migrations/0113_finance_partner_agreement_shares.sql",
      "utf8",
    ),
  );
}, 30000);
afterAll(async () => {
  await state.db?.close();
});
beforeEach(async () => {
  // Tests reset disposable tables without invoking the production restore API.
  await state.db.exec(`TRUNCATE finance_workspaces RESTART IDENTITY CASCADE;
    INSERT INTO finance_workspaces(id,code,name) VALUES(1,'AASTHIX','AASTHIX TALENT');
    INSERT INTO finance_partners(id,workspace_id,name) VALUES(1,1,'Sample Partner');`);
  state.access = {
    role: "workspace_owner",
    user_id: 1,
    permissions: { "finance.view": true, "finance.manage": true },
  };
  await initializeBooks(1, 1, "Verified disposable test backup");
});
it("posts capital, loan and personally paid expenses separately with real debit/credit balances", async () => {
  const db = state.db;
  const accounts = (await db.query("SELECT id,code FROM finance_book_accounts"))
    .rows;
  const bank = Number(accounts.find((a: any) => a.code === "BANK").id),
    cost = Number(accounts.find((a: any) => a.code === "EXPENSE").id);
  await bookTransaction(1, (c) =>
    postEntry(c, 1, 1, entry({ bankAccountId: bank })),
  );
  await bookTransaction(1, (c) =>
    postEntry(
      c,
      1,
      1,
      entry({ bankAccountId: bank, template: "loan", amountMinor: 20000 }),
    ),
  );
  await bookTransaction(1, (c) =>
    postEntry(
      c,
      1,
      1,
      entry({
        template: "partner_expense",
        categoryAccountId: cost,
        amountMinor: 10000,
      }),
    ),
  );
  await bookTransaction(1, (c) =>
    postEntry(
      c,
      1,
      1,
      entry({
        template: "reimbursement",
        bankAccountId: bank,
        amountMinor: 5000,
      }),
    ),
  );
  const data = await readBooks(1, period);
  expect(data.totals).toMatchObject({
    bankClosingMinor: 115000,
    expenseMinor: 10000,
    assetsMinor: 115000,
    equityMinor: 100000,
    liabilitiesMinor: 25000,
    retainedMinor: -10000,
  });
  expect(data.partners![0]).toMatchObject({
    creditMinor: 130000,
    debitMinor: 5000,
    closingMinor: 125000,
  });
  expect(data.accounts!.reduce((sum, a) => sum + a.closingMinor, 0)).toBe(0);
});
it("carries opening balances across financial years and preserves inactive partner statements", async () => {
  await bookTransaction(1, (c) =>
    postEntry(c, 1, 1, entry({ date: "2026-03-31" })),
  );
  await state.db.query(
    "UPDATE finance_partners SET is_active=false WHERE id=1",
  );
  const data = await readBooks(1, period);
  expect(data.partners![0]).toMatchObject({
    openingMinor: 100000,
    creditMinor: 0,
    closingMinor: 100000,
  });
  expect(data.partners![0].annual[0]).toMatchObject({
    year: "FY 2025-26",
    capitalMinor: 100000,
  });
});
it("enforces retry identity, database balance constraints, workspace ownership and rollback", async () => {
  const request = { action: "entry", ...entry() };
  const first = await POST(body(request));
  expect(first.status).toBe(200);
  expect((await POST(body(request))).status).toBe(200);
  expect((await POST(body({ ...request, amountMinor: 200000 }))).status).toBe(
    409,
  );
  expect(
    (await state.db.query("SELECT * FROM finance_vouchers")).rows,
  ).toHaveLength(1);
  await expect(
    bookTransaction(1, async (db) => {
      await db.query(
        "INSERT INTO finance_vouchers(workspace_id,voucher_date,kind,narration,idempotency_key,request_hash) VALUES(1,'2026-05-01','bad','bad','bad-save-key','x')",
      );
    }),
  ).rejects.toThrow(/balanced/);
  expect(
    (await api({ action: "entry", ...entry({ bankAccountId: 999 }) })).status,
  ).toBe(400);
  expect(
    (await state.db.query("SELECT * FROM finance_vouchers")).rows,
  ).toHaveLength(1);
});
it("locks periods, preserves posted history and records reversals in an open period", async () => {
  const result = await bookTransaction(1, (c) => postEntry(c, 1, 1, entry()));
  await expect(
    state.db.query("DELETE FROM finance_vouchers WHERE id=$1", [
      result.voucherId,
    ]),
  ).rejects.toThrow(/immutable/);
  expect(
    (
      await api({
        action: "lock",
        from: "2026-05-01",
        to: "2026-05-31",
        note: "Closed test month",
      })
    ).status,
  ).toBe(200);
  expect((await api({ action: "entry", ...entry() })).status).toBe(409);
  await bookTransaction(1, (c) =>
    reverseVoucher(c, 1, 1, {
      id: result.voucherId,
      date: "2026-06-01",
      note: "Correct contribution",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect((await readBooks(1, period)).totals!.bankClosingMinor).toBe(0);
});
it("tracks invoices, partial receipts, explicit TDS and credit notes without over-settling", async () => {
  const doc = await bookTransaction(1, (c) =>
    createBill(c, 1, 1, {
      kind: "invoice",
      counterparty: "Sample customer",
      number: "INV-1",
      date: "2026-05-01",
      dueDate: "2026-05-31",
      netMinor: 100000,
      taxMinor: 0,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  await bookTransaction(1, (c) =>
    settleBill(c, 1, 1, {
      documentId: doc.documentId,
      bankAccountId: 1,
      amountMinor: 40000,
      tdsMinor: 0,
      date: "2026-05-10",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect((await readBooks(1, period)).documents![0].outstandingMinor).toBe(
    60000,
  );
  await expect(
    bookTransaction(1, (c) =>
      settleBill(c, 1, 1, {
        documentId: doc.documentId,
        bankAccountId: 1,
        amountMinor: 60001,
        tdsMinor: 0,
        date: "2026-05-10",
        idempotencyKey: crypto.randomUUID(),
      }),
    ),
  ).rejects.toThrow(/outstanding/);
  await bookTransaction(1, (c) =>
    settleBill(c, 1, 1, {
      documentId: doc.documentId,
      bankAccountId: 1,
      creditNote: true,
      amountMinor: 60000,
      tdsMinor: 0,
      date: "2026-05-10",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect((await readBooks(1, period)).documents![0].outstandingMinor).toBe(0);
  expect((await readBooks(1, period)).totals!.incomeMinor).toBe(40000);
  expect(
    (
      await api({
        action: "bill",
        kind: "bill",
        counterparty: "Supplier",
        number: "B1",
        date: "2026-05-01",
        dueDate: "2026-06-01",
        netMinor: 10000,
        taxMinor: 1800,
      })
    ).status,
  ).toBe(400);
});
it("imports bank rows after preview, prevents duplicates and reconciles matched receipts", async () => {
  await bookTransaction(1, (c) => postEntry(c, 1, 1, entry()));
  const csv =
    "date,description,reference,money_in,money_out\n2026-05-01,Capital,REF-1,1000.00,";
  const input = { accountId: 1, filename: "statement.csv", csv };
  expect(
    await bookTransaction(1, (c) =>
      importStatement(c, 1, 1, { ...input, preview: true }),
    ),
  ).toMatchObject({ validRows: 1, errors: [], duplicates: [] });
  await bookTransaction(1, (c) => importStatement(c, 1, 1, input));
  const row = (await state.db.query("SELECT id FROM finance_bank_rows"))
    .rows[0];
  const line = (
    await state.db.query(
      "SELECT id FROM finance_voucher_lines WHERE account_id=1",
    )
  ).rows[0];
  await expect(
    bookTransaction(1, (c) =>
      reconcileBank(c, 1, 1, {
        accountId: 1,
        date: "2026-05-31",
        statementMinor: 100000,
      }),
    ),
  ).rejects.toThrow(/Match all/);
  await bookTransaction(1, (c) =>
    matchStatement(c, 1, 1, { rowId: Number(row.id), lineId: Number(line.id) }),
  );
  expect(
    await bookTransaction(1, (c) =>
      reconcileBank(c, 1, 1, {
        accountId: 1,
        date: "2026-05-31",
        statementMinor: 100000,
      }),
    ),
  ).toMatchObject({ reconciled: true });
  expect(
    (
      await bookTransaction(1, (c) =>
        importStatement(c, 1, 1, { ...input, preview: true }),
      )
    ).duplicates,
  ).toHaveLength(1);
  expect((await readBooks(1, period)).reconciliations![0].needs_review).toBe(
    false,
  );
  await bookTransaction(1, (c) =>
    matchStatement(c, 1, 1, {
      rowId: Number(row.id),
      note: "Correct a mistaken match",
    }),
  );
  expect((await readBooks(1, period)).reconciliations![0].needs_review).toBe(
    true,
  );
});
it("round-trips complete archives with original identifiers and audit, and retains the pre-restore state", async () => {
  await bookTransaction(1, (c) => postEntry(c, 1, 1, entry()));
  const backup = await exportBookBackup(1);
  await bookTransaction(1, (c) =>
    postEntry(c, 1, 1, entry({ amountMinor: 200000 })),
  );
  await expect(restoreBookBackup(backup, 1, 1, "wrong")).rejects.toThrow(
    /checksum/,
  );
  await restoreBookBackup(backup, 1, 1, backup.checksum);
  expect((await exportBookBackup(1)).tables).toEqual(backup.tables);
  expect(
    (await state.db.query("SELECT * FROM finance_restore_history")).rows,
  ).toHaveLength(1);
});
it("prevents employees and view-only users from direct mutation or posting", async () => {
  state.access = {
    role: "employee",
    user_id: 1,
    permissions: { "finance.view": true, "finance.manage": true },
  };
  expect((await GET(new Request("http://localhost/test"))).status).toBe(403);
  expect((await api({ action: "entry", ...entry() })).status).toBe(403);
  state.access = {
    role: "hr",
    user_id: 1,
    permissions: { "finance.view": true, "finance.manage": true },
  };
  expect((await api({ action: "entry", ...entry() })).status).toBe(403);
  expect((await api({ action: "settings", note: "test" })).status).toBe(403);
  expect((await api({ action: "import_original_history" })).status).toBe(403);
});
it("imports original history without deduplicating, editing, or posting source rows", async () => {
  const originals = [101, 102].map((id) => ({
    id,
    tx_id: `source-${id}`,
    kind: "partner_investment",
    tx_date: "2026-05-01",
    description: "Repeated entry / keep  spaces",
    category: "General",
    currency: "INR",
    total_minor: 123456,
    partner_id: 1,
    payments_json: [{ partnerId: 1, amountMinor: 123456 }],
    shares_json: [{ partnerId: 1, amountMinor: 123456 }],
    metadata_json: { originalReference: "00123" },
  }));
  for (const row of originals) {
    await state.db.query(
      "INSERT INTO finance_source_archive(workspace_id,source_table,source_id,original) VALUES(1,'finance_transactions',$1,$2::jsonb)",
      [row.id, JSON.stringify(row)],
    );
    await state.db.query(
      "INSERT INTO finance_migration_reviews(workspace_id,source_id,reason,source_hash) VALUES(1,$1,'Review',$2)",
      [row.id, row.tx_id],
    );
  }
  const action = { action: "import_original_history" };
  const first = await api(action);
  expect(first.status).toBe(200);
  const result = await first.json();
  expect(result).toMatchObject({
    rowCount: 2,
    firstDate: "2026-05-01",
    lastDate: "2026-05-01",
  });
  expect(await (await api(action)).json()).toEqual(result);

  const data = await readBooks(1, period);
  expect(data.config.settings.originalHistoryImport).toEqual(result);
  expect(data.unresolved).toBe(2);
  expect(data.lines).toHaveLength(0);
  expect(data.legacyTotals?.investedMinor).toBe(246912);
  expect(data.originalSummary).toMatchObject({
    rowCount: 2,
    investedMinor: 246912,
    partners: [{ id: 1, periodMinor: 246912, amountMinor: 246912 }],
  });
  const exported = await GET(
    new Request("http://localhost/test?report=original-history&export=json"),
  );
  expect(exported.status).toBe(200);
  expect(await exported.json()).toEqual(originals);
  const backup = await exportBookBackup(1);
  expect(
    backup.tables.finance_source_archive
      .filter((row) => row.source_table === "finance_transactions")
      .map((row) => row.original),
  ).toEqual(originals);
  expect(
    backup.tables.finance_book_audit.filter(
      (row) => row.action === action.action,
    ),
  ).toHaveLength(1);
});
it("counts original company account rows in the selected period without changing posted balances", async () => {
  const source = [
    [101, "2026-03-01", "credit", 20000, "company_account_entry"],
    [102, "2026-05-01", "credit", 10000, "company_account_entry"],
    [103, "2026-05-01", "credit", 10000, "company_account_entry"],
    [104, "2026-05-31", "debit", 3000, "company_account_entry"],
    [105, "2026-06-01", "credit", 500, "company_account_entry"],
    [106, "2026-05-01", null, 10000, "company_inflow"],
  ] as const;
  for (const [id, date, direction, amount, kind] of source) {
    await state.db.query(
      "INSERT INTO finance_source_archive(workspace_id,source_table,source_id,original) VALUES(1,'finance_transactions',$1,$2::jsonb)",
      [
        id,
        JSON.stringify({
          id,
          tx_date: date,
          kind,
          total_minor: amount,
          account_entry_type: direction,
        }),
      ],
    );
    await state.db.query(
      "INSERT INTO finance_migration_reviews(workspace_id,source_id,reason,source_hash) VALUES(1,$1,'Review',$2)",
      [id, String(id)],
    );
  }
  const monthly = (month: string) =>
    readBooks(1, new URLSearchParams({ preset: "monthly", month }));
  const may = await monthly("2026-05");
  expect(may.originalSummary).toMatchObject({
    rowCount: 4,
    openingMinor: 20000,
    closingMinor: 37000,
    creditsMinor: 20000,
    debitsMinor: 3000,
    bankAsOf: "2026-05-31",
  });
  expect(may.lines).toHaveLength(0);
  expect(may.originalBankAnnual).toEqual([
    {
      year: "FY 2025-26",
      openingMinor: 0,
      creditsMinor: 20000,
      debitsMinor: 0,
      closingMinor: 20000,
    },
    {
      year: "FY 2026-27",
      openingMinor: 20000,
      creditsMinor: 20000,
      debitsMinor: 3000,
      closingMinor: 37000,
    },
  ]);
  expect(may.totals?.bankClosingMinor).toBe(0);
  expect((await monthly("2026-02")).originalSummary).toMatchObject({
    rowCount: 0,
    openingMinor: 0,
    closingMinor: 0,
    bankAsOf: null,
  });
  expect((await api({ action: "import_original_history" })).status).toBe(200);
  const params = "preset=monthly&month=2026-05&report=company-yearly";
  const csv = await GET(
    new Request(`http://localhost/test?${params}&export=csv`),
  );
  expect(csv.status).toBe(200);
  expect(await csv.text()).toContain('"FY 2026-27","200.00","200.00","30.00","370.00"');
  const pdf = await GET(
    new Request(`http://localhost/test?${params}&export=pdf`),
  );
  expect(pdf.headers.get("content-type")).toBe("application/pdf");
});
it("exports long statements across PDF pages with matching totals and safe CSV cells", async () => {
  for (let i = 0; i < 40; i++)
    await bookTransaction(1, (c) =>
      postEntry(c, 1, 1, entry({ narration: "=Unsafe formula " + i })),
    );
  const data = await readBooks(1, period);
  const response = await exportBookReport(
    data,
    new URLSearchParams({ report: "partner", partnerId: "1", export: "pdf" }),
  );
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.load(await response.arrayBuffer());
  expect(pdf.getPageCount()).toBeGreaterThan(1);
  const csv = await (
    await exportBookReport(
      data,
      new URLSearchParams({ report: "ledger", export: "csv" }),
    )
  ).text();
  expect(csv).toContain("'=Unsafe formula");
  expect(data.partners![0].closingMinor).toBe(4000000);
});
it("preserves source records and resolves a verified investment and receipt group exactly once", async () => {
  const records = [
    {
      id: 11,
      tx_id: "source-11",
      kind: "partner_investment",
      tx_date: "2026-05-01",
      description: "Legacy contribution",
      total_minor: 100000,
      currency: "INR",
      partner_id: 1,
      metadata_json: {},
      payments_json: [{ partnerId: 1, amountMinor: 100000 }],
    },
    {
      id: 12,
      tx_id: "source-12",
      kind: "company_account_entry",
      account_entry_type: "credit",
      tx_date: "2026-05-01",
      description: "Legacy contribution",
      total_minor: 100000,
      currency: "INR",
      partner_id: null,
      metadata_json: { linkedSourceTxId: "source-11" },
      payments_json: [],
    },
  ];
  for (const row of records) {
    await state.db.query(
      "INSERT INTO finance_source_archive(workspace_id,source_table,source_id,original) VALUES(1,'finance_transactions',$1,$2::jsonb)",
      [row.id, JSON.stringify(row)],
    );
    await state.db.query(
      "INSERT INTO finance_migration_reviews(workspace_id,source_id,reason,source_hash) VALUES(1,$1,'Review','test')",
      [row.id],
    );
  }
  const review = (
    await state.db.query(
      "SELECT id FROM finance_migration_reviews WHERE source_id=11",
    )
  ).rows[0];
  const classified = await api({
    action: "entry",
    ...entry(),
    reviewId: Number(review.id),
    resolutionNote: "Confirmed bank receipt and capital classification.",
  });
  expect(classified.status).toBe(200);
  const data = await readBooks(1, period);
  expect(data.unresolved).toBe(0);
  expect(data.totals!.bankClosingMinor).toBe(100000);
  expect(data.legacyPartners![0].amountMinor).toBe(100000);
  expect(
    (
      await api({
        action: "entry",
        ...entry(),
        reviewId: Number(review.id),
        resolutionNote: "Duplicate classification.",
      })
    ).status,
  ).toBe(409);
  expect(
    (await state.db.query("SELECT * FROM finance_vouchers")).rows,
  ).toHaveLength(1);
  await expect(
    state.db.query("UPDATE finance_source_archive SET original='{}'"),
  ).rejects.toThrow(/immutable/);
});
it("allocates customer and supplier advances without recognising the advance as revenue", async () => {
  const advance = await bookTransaction(1, (c) =>
    recordBillAdvance(c, 1, 1, {
      kind: "customer",
      counterparty: "Customer",
      amountMinor: 80000,
      bankAccountId: 1,
      date: "2026-05-01",
      reference: "ADV-1",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect((await readBooks(1, period)).totals!.incomeMinor).toBe(0);
  const invoice = await bookTransaction(1, (c) =>
    createBill(c, 1, 1, {
      kind: "invoice",
      counterparty: "Customer",
      number: "INV-ADV",
      date: "2026-05-02",
      dueDate: "2026-05-31",
      netMinor: 100000,
      taxMinor: 0,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  await bookTransaction(1, (c) =>
    settleBill(c, 1, 1, {
      documentId: invoice.documentId,
      advanceId: advance.advanceId,
      bankAccountId: 0,
      amountMinor: 50000,
      tdsMinor: 0,
      date: "2026-05-03",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const data = await readBooks(1, period);
  expect(data.advances![0].remaining_minor).toBe("30000");
  expect(data.documents![0].outstandingMinor).toBe(50000);
  expect(data.totals!.bankClosingMinor).toBe(80000);
  await expect(
    bookTransaction(1, (c) =>
      settleBill(c, 1, 1, {
        documentId: invoice.documentId,
        advanceId: advance.advanceId,
        bankAccountId: 0,
        amountMinor: 40000,
        tdsMinor: 0,
        date: "2026-05-03",
        idempotencyKey: crypto.randomUUID(),
      }),
    ),
  ).rejects.toThrow(/remaining advance/);
});
it("reverses an advance allocation without rewriting past balances and refunds only the remainder", async () => {
  const advance = await bookTransaction(1, (c) =>
    recordBillAdvance(c, 1, 1, {
      kind: "customer",
      counterparty: "Customer",
      bankAccountId: 1,
      amountMinor: 80000,
      date: "2026-05-01",
      reference: "Advance",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const doc = await bookTransaction(1, (c) =>
    createBill(c, 1, 1, {
      kind: "invoice",
      counterparty: "Customer",
      number: "REV-1",
      date: "2026-05-02",
      dueDate: "2026-05-31",
      netMinor: 100000,
      taxMinor: 0,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  await bookTransaction(1, (c) =>
    settleBill(c, 1, 1, {
      documentId: doc.documentId,
      advanceId: advance.advanceId,
      amountMinor: 50000,
      tdsMinor: 0,
      bankAccountId: 0,
      date: "2026-05-03",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const settlement = Number(
    (await state.db.query("SELECT id FROM finance_settlements")).rows[0].id,
  );
  await bookTransaction(1, (c) =>
    reverseSettlement(c, 1, 1, {
      settlementId: settlement,
      date: "2026-06-01",
      note: "Correct mistaken allocation",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const may = await readBooks(
    1,
    new URLSearchParams({ preset: "monthly", month: "2026-05" }),
  );
  expect(may.documents![0].outstandingMinor).toBe(50000);
  expect(may.advances![0].remaining_minor).toBe("30000");
  expect((await readBooks(1, period)).documents![0].outstandingMinor).toBe(
    100000,
  );
  await expect(
    bookTransaction(1, (c) =>
      settleBill(c, 1, 1, {
        documentId: doc.documentId,
        amountMinor: 100000,
        tdsMinor: 0,
        bankAccountId: 1,
        date: "2026-05-10",
        idempotencyKey: crypto.randomUUID(),
      }),
    ),
  ).rejects.toThrow(/latest settlement/);
  await bookTransaction(1, (c) =>
    refundBillAdvance(c, 1, 1, {
      advanceId: advance.advanceId,
      amountMinor: 80000,
      bankAccountId: 1,
      date: "2026-06-02",
      reference: "Refund",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const final = await readBooks(1, period);
  expect(final.advances![0].remaining_minor).toBe("0");
  expect(final.totals!.bankClosingMinor).toBe(0);
  await expect(
    bookTransaction(1, (c) =>
      refundBillAdvance(c, 1, 1, {
        advanceId: advance.advanceId,
        amountMinor: 1,
        bankAccountId: 1,
        date: "2026-06-02",
        reference: "Over refund",
        idempotencyKey: crypto.randomUUID(),
      }),
    ),
  ).rejects.toThrow(/remaining advance/);
});
it("posts reviewed GST and withheld TDS using explicit zero and actual settlement values", async () => {
  expect(
    (
      await api({
        action: "settings",
        gstReviewed: true,
        tdsReviewed: true,
        note: "Verified sample configuration.",
      })
    ).status,
  ).toBe(200);
  const doc = await bookTransaction(1, (c) =>
    createBill(c, 1, 1, {
      kind: "invoice",
      counterparty: "Customer",
      number: "GST-1",
      date: "2026-05-01",
      dueDate: "2026-05-31",
      netMinor: 100000,
      taxMinor: 18000,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  await bookTransaction(1, (c) =>
    settleBill(c, 1, 1, {
      documentId: doc.documentId,
      bankAccountId: 1,
      amountMinor: 118000,
      tdsMinor: 10000,
      date: "2026-05-02",
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  const data = await readBooks(1, period);
  expect(data.documents![0].outstandingMinor).toBe(0);
  expect(data.totals).toMatchObject({
    bankClosingMinor: 108000,
    incomeMinor: 100000,
    liabilitiesMinor: 18000,
    assetsMinor: 118000,
  });
  expect(data.accounts!.find((a) => a.code === "TDS_IN")!.closingMinor).toBe(
    10000,
  );
});
it("validates historical dates, empty months, leap days and commitment agreements", async () => {
  expect(
    (await api({ action: "entry", ...entry({ date: "2026-02-30" }) })).status,
  ).toBe(400);
  expect(
    (await api({ action: "entry", ...entry({ date: "2099-01-01" }) })).status,
  ).toBe(400);
  await bookTransaction(1, (c) =>
    postEntry(c, 1, 1, entry({ date: "2024-02-29" })),
  );
  expect(
    (
      await readBooks(
        1,
        new URLSearchParams({ preset: "monthly", month: "2026-01" }),
      )
    ).lines,
  ).toHaveLength(0);
  expect(
    (
      await api({
        action: "agreement",
        partnerId: 1,
        from: "2026-04-01",
        to: "2027-03-31",
        amountMinor: 500000,
        ownershipBasisPoints: 2500,
        profitShareBasisPoints: 3000,
        note: "Signed test agreement.",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await api({
        action: "agreement",
        partnerId: 1,
        from: "2026-05-01",
        to: "2026-06-30",
        amountMinor: 100000,
        note: "Overlapping.",
      })
    ).status,
  ).toBe(400);
  expect(
    (await readBooks(1, period)).partners![0].agreements[0].outstandingMinor,
  ).toBe(500000);
  expect((await readBooks(1, period)).partners![0].agreements[0]).toMatchObject(
    { ownership_basis_points: 2500, profit_share_basis_points: 3000 },
  );
  const another = await (
    await api({ action: "partner", name: "Another partner" })
  ).json();
  expect(
    (
      await api({
        action: "agreement",
        partnerId: another.partnerId,
        from: "2026-06-01",
        to: "2026-06-30",
        amountMinor: 0,
        note: "Exceeds combined ownership",
        ownershipBasisPoints: 7501,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api({
        action: "agreement",
        partnerId: 1,
        from: "2028-04-01",
        to: "2029-03-31",
        amountMinor: 0,
        note: "Invalid share",
        ownershipBasisPoints: 10001,
      })
    ).status,
  ).toBe(400);
});

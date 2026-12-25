import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { getWorkspace } from "@/lib/finance/service";
import {
  audit,
  bookTransaction,
  canonicalJson,
  canPost,
  checkPeriod,
  createBill,
  dateOnly,
  ensurePartnerAccounts,
  FinanceError,
  initializeBooks,
  money,
  postEntry,
  postVoucher,
  readBooks,
  recordBillAdvance,
  requireBooks,
  reverseVoucher,
  reverseSettlement,
  refundBillAdvance,
  settleBill,
} from "@/lib/finance/books";
import {
  importStatement,
  matchStatement,
  reconcileBank,
} from "@/lib/finance/bank";
import { exportBookReport } from "@/lib/finance/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const MAX_BOOKS_BODY_BYTES = 3_000_000;

function failure(error: unknown) {
  console.error(
    "Finance books request failed",
    error instanceof Error ? error.message : "Unknown error",
  );
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "23505"
  ) {
    return NextResponse.json(
      {
        error:
          "A record with this reference already exists. Reload Finance and check the existing record.",
      },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(
    {
      error:
        error instanceof FinanceError
          ? error.message
          : "Unable to complete the Finance request. No partial changes were saved.",
    },
    { status: error instanceof FinanceError ? error.status : 500, headers: NO_STORE_HEADERS },
  );
}
export async function GET(request: Request) {
  const auth = await requirePermission("finance.view");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const workspace = await getWorkspace(),
      params = new URL(request.url).searchParams;
    const data = await readBooks(workspace.id, params);
    if (params.has("export")) return exportBookReport(data, params);
    return NextResponse.json(
      {
        ...data,
        access: {
          manage: auth.access.permissions["finance.manage"] === true,
          post: canPost(auth.access),
          owner: auth.access.role === "workspace_owner",
          lock:
            auth.access.role === "workspace_owner" ||
            auth.access.permissions["finance.lock"] === true,
        },
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(request: Request) {
  const auth = await requirePermission("finance.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BOOKS_BODY_BYTES)
      throw new FinanceError("Request is too large.", 413);
    const input = JSON.parse(rawBody);
    if (!input || typeof input.action !== "string")
      throw new FinanceError("Choose a Finance action.");
    for (const field of [
      "creditNote",
      "independentSource",
      "active",
      "isBank",
      "gstReviewed",
      "tdsReviewed",
    ]) {
      if (input[field] != null && typeof input[field] !== "boolean")
        throw new FinanceError("Check the selected options.");
    }
    const workspace = (await getWorkspace()).id,
      actor = auth.access.user_id,
      owner = auth.access.role === "workspace_owner";
    if (
      ["initialize", "settings", "import_original_history"].includes(
        input.action,
      ) &&
      !owner
    )
      throw new FinanceError("Workspace owner access is required.", 403);
    if (
      [
        "entry",
        "journal",
        "reverse",
        "bill",
        "settle",
        "bill_advance",
        "reverse_settlement",
        "advance_refund",
      ].includes(input.action) &&
      !canPost(auth.access)
    )
      throw new FinanceError("Posting access is required.", 403);
    if (
      input.action === "lock" &&
      !owner &&
      !auth.access.permissions["finance.lock"]
    )
      throw new FinanceError("Period locking access is required.", 403);
    if (input.action === "initialize")
      return NextResponse.json(
        await initializeBooks(workspace, actor, input.backupReference),
      );
    const result = await bookTransaction(workspace, async (db) => {
      const books = await requireBooks(db, workspace);
      if (input.action === "bank_preview")
        return importStatement(db, workspace, actor, {
          ...input,
          preview: true,
        });
      if (
        typeof input.idempotencyKey !== "string" ||
        input.idempotencyKey.length < 8 ||
        input.idempotencyKey.length > 150
      )
        throw new FinanceError("A save reference is required.");
      const hash = createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex");
      const prior = (
        await db.query(
          "SELECT request_hash,result FROM finance_book_commands WHERE workspace_id=$1 AND idempotency_key=$2",
          [workspace, input.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.request_hash !== hash)
          throw new FinanceError(
            "This save reference was already used for different details.",
            409,
          );
        return prior.result;
      }
      let output: unknown;
      switch (input.action) {
        case "import_original_history": {
          const previous = books.settings?.originalHistoryImport;
          if (previous) return previous;
          const source = (
            await db.query(
              `SELECT count(*)::int AS "rowCount", count(r.id)::int AS "reviewCount",
                      min(a.original->>'tx_date') AS "firstDate", max(a.original->>'tx_date') AS "lastDate"
               FROM finance_source_archive a LEFT JOIN finance_migration_reviews r
                 ON r.workspace_id=a.workspace_id AND r.source_id=a.source_id
               WHERE a.workspace_id=$1 AND a.source_table='finance_transactions'`,
              [workspace],
            )
          ).rows[0];
          if (!source.rowCount)
            throw new FinanceError(
              "There are no archived Finance transactions to import.",
            );
          if (source.rowCount !== source.reviewCount)
            throw new FinanceError(
              "The archive and review queue do not match. Check the archive before importing.",
              409,
            );
          output = {
            rowCount: source.rowCount,
            firstDate: source.firstDate,
            lastDate: source.lastDate,
            importedAt: new Date().toISOString(),
          };
          await db.query(
            "UPDATE finance_books SET settings=settings || jsonb_build_object('originalHistoryImport',$2::jsonb) WHERE workspace_id=$1",
            [workspace, JSON.stringify(output)],
          );
          break;
        }
        case "entry":
          output = await postEntry(db, workspace, actor, input);
          break;
        case "journal":
          if (!input.reason?.trim())
            throw new FinanceError("Explain this journal adjustment.");
          if (Array.isArray(input.lines)) {
            if (
              (
                await db.query(
                  "SELECT 1 FROM finance_book_accounts WHERE workspace_id=$1 AND id=ANY($2::bigint[]) AND code IN ('AR','AP','CUSTOMER_ADV','SUPPLIER_ADV')",
                  [
                    workspace,
                    input.lines.map(
                      (line: { accountId: number }) => line.accountId,
                    ),
                  ],
                )
              ).rowCount
            ) {
              throw new FinanceError(
                "Use Income & Bills for receivable, payable and advance corrections.",
              );
            }
            const taxAccounts = (
              await db.query(
                "SELECT code FROM finance_book_accounts WHERE workspace_id=$1 AND id=ANY($2::bigint[]) AND code IN ('GST_IN','GST_OUT','TDS_IN','TDS_OUT')",
                [
                  workspace,
                  input.lines.map(
                    (line: { accountId: number }) => line.accountId,
                  ),
                ],
              )
            ).rows;
            const settings = (await requireBooks(db, workspace)).settings;
            if (
              taxAccounts.some(
                (a) =>
                  (a.code.startsWith("GST") && !settings.gstReviewed) ||
                  (a.code.startsWith("TDS") && !settings.tdsReviewed),
              )
            )
              throw new FinanceError(
                "Verify tax treatment in Finance settings before posting tax journals.",
              );
          }
          output = {
            voucherId: await postVoucher(db, workspace, actor, {
              date: input.date,
              kind: "journal",
              narration: input.reason,
              reference: input.reference,
              idempotencyKey: input.idempotencyKey,
              lines: input.lines,
            }),
          };
          break;
        case "reverse":
          output = await reverseVoucher(db, workspace, actor, input);
          break;
        case "bill":
          output = await createBill(db, workspace, actor, input);
          break;
        case "settle":
          output = await settleBill(db, workspace, actor, input);
          break;
        case "bill_advance":
          output = await recordBillAdvance(db, workspace, actor, input);
          break;
        case "reverse_settlement":
          output = await reverseSettlement(db, workspace, actor, input);
          break;
        case "advance_refund":
          output = await refundBillAdvance(db, workspace, actor, input);
          break;
        case "bank_import":
          output = await importStatement(db, workspace, actor, input);
          break;
        case "bank_match":
          output = await matchStatement(db, workspace, actor, input);
          break;
        case "bank_reconcile":
          output = await reconcileBank(db, workspace, actor, input);
          break;
        case "account": {
          if (
            !/^[A-Z0-9_]{2,40}$/.test(input.code) ||
            !input.name?.trim() ||
            !["asset", "liability", "equity", "income", "expense"].includes(
              input.accountType,
            )
          )
            throw new FinanceError(
              "Enter a unique account code, name and type.",
            );
          if (input.isBank && input.accountType !== "asset")
            throw new FinanceError("Bank and cash accounts must be assets.");
          const row = (
            await db.query(
              "INSERT INTO finance_book_accounts(workspace_id,code,name,account_type,is_bank) VALUES($1,$2,$3,$4,$5) RETURNING id",
              [
                workspace,
                input.code,
                input.name.trim(),
                input.accountType,
                Boolean(input.isBank),
              ],
            )
          ).rows[0];
          output = { accountId: Number(row.id) };
          break;
        }
        case "partner": {
          if (
            !input.name?.trim() ||
            (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email))
          )
            throw new FinanceError(
              "Enter a partner name and valid optional email.",
            );
          if (input.joinedAt) dateOnly(input.joinedAt);
          const existing = input.partnerId
            ? (
                await db.query(
                  "SELECT id FROM finance_partners WHERE workspace_id=$1 AND id=$2",
                  [workspace, input.partnerId],
                )
              ).rows[0]
            : null;
          if (input.partnerId && !existing)
            throw new FinanceError("Partner not found.");
          const row = existing
            ? (
                await db.query(
                  "UPDATE finance_partners SET name=$3,email=$4,role_label=$5,joined_at=$6,is_active=$7,updated_at=NOW() WHERE workspace_id=$1 AND id=$2 RETURNING id",
                  [
                    workspace,
                    input.partnerId,
                    input.name.trim(),
                    input.email || null,
                    input.roleLabel || null,
                    input.joinedAt || null,
                    input.active !== false,
                  ],
                )
              ).rows[0]
            : (
                await db.query(
                  "INSERT INTO finance_partners(workspace_id,name,email,role_label,joined_at) VALUES($1,$2,$3,$4,$5) RETURNING id",
                  [
                    workspace,
                    input.name.trim(),
                    input.email || null,
                    input.roleLabel || null,
                    input.joinedAt || null,
                  ],
                )
              ).rows[0];
          await ensurePartnerAccounts(db, workspace, Number(row.id));
          output = { partnerId: Number(row.id) };
          break;
        }
        case "agreement": {
          const shares = [
            input.ownershipBasisPoints ?? null,
            input.profitShareBasisPoints ?? null,
          ];
          if (
            shares.some(
              (value) =>
                value !== null &&
                (!Number.isInteger(value) || value < 0 || value > 10000),
            )
          )
            throw new FinanceError(
              "Ownership and profit share must be between 0 and 100 percent.",
            );
          await ensurePartnerAccounts(db, workspace, money(input.partnerId));
          const from = dateOnly(input.from),
            to = dateOnly(input.to);
          if (from > to || !input.note?.trim())
            throw new FinanceError("Enter an agreement period and note.");
          for (const [index, column] of [
            "ownership_basis_points",
            "profit_share_basis_points",
          ].entries()) {
            if (shares[index] === null) continue;
            const exceeds = (
              await db.query(
                `WITH points AS (
              SELECT $2::date AS day UNION SELECT from_date FROM finance_partner_agreements WHERE workspace_id=$1 AND from_date BETWEEN $2::date AND $3::date)
              SELECT 1 FROM points p WHERE (SELECT COALESCE(sum(${column}),0) FROM finance_partner_agreements a
              WHERE a.workspace_id=$1 AND a.from_date<=p.day AND a.to_date>=p.day)+$4>10000 LIMIT 1`,
                [workspace, from, to, shares[index]],
              )
            ).rowCount;
            if (exceeds)
              throw new FinanceError(
                "Combined agreed ownership or profit shares cannot exceed 100 percent during an overlapping period.",
              );
          }
          if (
            (
              await db.query(
                "SELECT 1 FROM finance_partner_agreements WHERE workspace_id=$1 AND partner_id=$2 AND from_date<=$4 AND to_date>=$3",
                [workspace, input.partnerId, from, to],
              )
            ).rowCount
          )
            throw new FinanceError(
              "This partner already has a commitment agreement for an overlapping period.",
            );
          await db.query(
            "INSERT INTO finance_partner_agreements(workspace_id,partner_id,from_date,to_date,commitment_minor,note,created_by,ownership_basis_points,profit_share_basis_points) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            [
              workspace,
              input.partnerId,
              from,
              to,
              money(input.amountMinor, true),
              input.note,
              actor,
              ...shares,
            ],
          );
          output = { saved: true };
          break;
        }
        case "lock": {
          const from = dateOnly(input.from),
            to = dateOnly(input.to);
          if (from > to || !input.note?.trim())
            throw new FinanceError("Enter the period and a reason.");
          await checkPeriod(db, workspace, to);
          if (
            (
              await db.query(
                "SELECT 1 FROM finance_migration_reviews r JOIN finance_source_archive s ON s.workspace_id=r.workspace_id AND s.source_id=r.source_id AND s.source_table='finance_transactions' WHERE r.workspace_id=$1 AND r.voucher_id IS NULL AND (s.original->>'tx_date')::date BETWEEN $2 AND $3",
                [workspace, from, to],
              )
            ).rowCount
          )
            throw new FinanceError(
              "Resolve historical records in this period before locking.",
            );
          await db.query(
            "INSERT INTO finance_period_locks(workspace_id,from_date,to_date,reason,created_by) VALUES($1,$2,$3,$4,$5)",
            [workspace, from, to, input.note, actor],
          );
          output = { locked: true };
          break;
        }
        case "unlock":
          if (!owner)
            throw new FinanceError(
              "Only the workspace owner can unlock a period.",
              403,
            );
          if (!input.note?.trim())
            throw new FinanceError("Explain the unlock.");
          const deleted = await db.query(
            "DELETE FROM finance_period_locks WHERE workspace_id=$1 AND id=$2 RETURNING id",
            [workspace, input.lockId],
          );
          if (!deleted.rowCount)
            throw new FinanceError("Period lock not found.", 404);
          output = { unlocked: true };
          break;
        case "settings":
          if (!input.note?.trim())
            throw new FinanceError("Record the Finance/CA verification note.");
          await db.query(
            `UPDATE finance_books SET settings=settings || $2::jsonb WHERE workspace_id=$1`,
            [
              workspace,
              JSON.stringify({
                entityName: String(input.entityName || ""),
                gstin: String(input.gstin || ""),
                gstReviewed: input.gstReviewed === true,
                tdsReviewed: input.tdsReviewed === true,
                verificationNote: input.note,
                verifiedBy: actor,
                verifiedAt: new Date().toISOString(),
              }),
            ],
          );
          output = { saved: true };
          break;
        default:
          throw new FinanceError("Unknown Finance action.");
      }
      await audit(db, workspace, actor, input.action, {
        result: output,
        note: input.note || input.reason || null,
      });
      await db.query(
        "INSERT INTO finance_book_commands(workspace_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4::jsonb)",
        [workspace, input.idempotencyKey, hash, JSON.stringify(output)],
      );
      return output;
    });
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}

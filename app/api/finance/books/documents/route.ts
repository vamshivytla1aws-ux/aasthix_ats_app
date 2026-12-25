import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { getWorkspace } from "@/lib/finance/service";
import { audit, bookTransaction, FinanceError, requireBooks } from "@/lib/finance/books";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const auth = await requirePermission("finance.view");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  const id = parsePositiveInt(new URL(request.url).searchParams.get("id"));
  if (!id)
    return NextResponse.json({ error: "Valid document id is required." }, { status: 400, headers: NO_STORE_HEADERS });
  try {
    const workspace = (await getWorkspace()).id;
    const row = (
      await query(
        "SELECT filename,mime,content FROM finance_book_documents WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      )
    ).rows[0];
    if (!row)
      return NextResponse.json({ error: "Document not found." }, { status: 404, headers: NO_STORE_HEADERS });
    return new NextResponse(row.content, {
      headers: {
        "Content-Type": row.mime,
        "Content-Disposition": `attachment; filename="${String(row.filename).replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        ...NO_STORE_HEADERS,
      },
    });
  } catch (error) {
    console.error("GET /api/finance/books/documents", error);
    return NextResponse.json({ error: "Unable to download document." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("finance.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    if (Number(request.headers.get("content-length") || 0) > 5_300_000)
      return NextResponse.json(
        { error: "Choose a file up to 5 MB." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size > 5_000_000 || !file.size)
      return NextResponse.json(
        { error: "Choose a file up to 5 MB." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    const buffer = Buffer.from(await file.arrayBuffer());
    const valid =
      (file.type === "application/pdf" &&
        buffer.subarray(0, 5).toString() === "%PDF-") ||
      (file.type === "image/png" &&
        buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") ||
      (file.type === "image/jpeg" &&
        buffer.subarray(0, 3).toString("hex") === "ffd8ff");
    if (!valid)
      return NextResponse.json(
        { error: "Choose a valid PDF, PNG or JPEG." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    const workspace = (await getWorkspace()).id;
    const result = await bookTransaction(workspace, async (db) => {
      await requireBooks(db, workspace);
      const rawVoucherId = form.get("voucherId");
      const rawPartnerId = form.get("partnerId");
      const voucherId = rawVoucherId ? parsePositiveInt(rawVoucherId) : null;
      const partnerId = rawPartnerId ? parsePositiveInt(rawPartnerId) : null;
      if (rawVoucherId && String(rawVoucherId).trim() !== "" && !voucherId)
        throw new FinanceError("Invalid voucher id.");
      if (rawPartnerId && String(rawPartnerId).trim() !== "" && !partnerId)
        throw new FinanceError("Invalid partner id.");
      if (!voucherId && !partnerId)
        throw new FinanceError("Choose a voucher or partner.");
      if (
        voucherId &&
        !(
          await db.query(
            "SELECT 1 FROM finance_vouchers WHERE workspace_id=$1 AND id=$2",
            [workspace, voucherId],
          )
        ).rowCount
      )
        throw new FinanceError("Voucher not found.", 404);
      if (
        partnerId &&
        !(
          await db.query(
            "SELECT 1 FROM finance_partners WHERE workspace_id=$1 AND id=$2",
            [workspace, partnerId],
          )
        ).rowCount
      )
        throw new FinanceError("Partner not found.", 404);
      const sha = createHash("sha256").update(buffer).digest("hex");
      const prior = (
        await db.query(
          "SELECT id FROM finance_book_documents WHERE workspace_id=$1 AND voucher_id IS NOT DISTINCT FROM $2 AND partner_id IS NOT DISTINCT FROM $3 AND sha256=$4",
          [workspace, voucherId, partnerId, sha],
        )
      ).rows[0];
      if (prior) return { documentId: Number(prior.id) };
      const safeName = String(file.name || "document").slice(0, 200);
      const row = (
        await db.query(
          "INSERT INTO finance_book_documents(workspace_id,voucher_id,partner_id,filename,mime,sha256,content,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [
            workspace,
            voucherId,
            partnerId,
            safeName,
            file.type,
            sha,
            buffer,
            auth.access.user_id,
          ],
        )
      ).rows[0];
      await audit(db, workspace, auth.access.user_id, "document.added", {
        id: row.id,
        voucherId,
        partnerId,
        sha,
      });
      return { documentId: Number(row.id) };
    });
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/finance/books/documents", error);
    return NextResponse.json(
      {
        error:
          error instanceof FinanceError
            ? error.message
            : "Unable to save document.",
      },
      { status: error instanceof FinanceError ? error.status : 400, headers: NO_STORE_HEADERS },
    );
  }
}

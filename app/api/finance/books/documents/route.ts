import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { getWorkspace } from "@/lib/finance/service";
import { audit, bookTransaction, requireBooks } from "@/lib/finance/books";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requirePermission("finance.view");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const id = Number(new URL(request.url).searchParams.get("id"));
  const workspace = (await getWorkspace()).id;
  const row = (
    await query(
      "SELECT filename,mime,content FROM finance_book_documents WHERE workspace_id=$1 AND id=$2",
      [workspace, id],
    )
  ).rows[0];
  if (!row)
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  return new NextResponse(row.content, {
    headers: {
      "Content-Type": row.mime,
      "Content-Disposition": `attachment; filename="${String(row.filename).replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export async function POST(request: Request) {
  const auth = await requirePermission("finance.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    if (Number(request.headers.get("content-length") || 0) > 5_300_000)
      return NextResponse.json(
        { error: "Choose a file up to 5 MB." },
        { status: 400 },
      );
    const form = await request.formData(),
      file = form.get("file");
    if (!(file instanceof File) || file.size > 5_000_000 || !file.size)
      return NextResponse.json(
        { error: "Choose a file up to 5 MB." },
        { status: 400 },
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
        { status: 400 },
      );
    const workspace = (await getWorkspace()).id;
    const result = await bookTransaction(workspace, async (db) => {
      await requireBooks(db, workspace);
      const voucherId = Number(form.get("voucherId")) || null,
        partnerId = Number(form.get("partnerId")) || null;
      if (!voucherId && !partnerId)
        throw new Error("Choose a voucher or partner.");
      if (
        voucherId &&
        !(
          await db.query(
            "SELECT 1 FROM finance_vouchers WHERE workspace_id=$1 AND id=$2",
            [workspace, voucherId],
          )
        ).rowCount
      )
        throw new Error("Voucher not found.");
      if (
        partnerId &&
        !(
          await db.query(
            "SELECT 1 FROM finance_partners WHERE workspace_id=$1 AND id=$2",
            [workspace, partnerId],
          )
        ).rowCount
      )
        throw new Error("Partner not found.");
      const sha = createHash("sha256").update(buffer).digest("hex");
      const prior = (
        await db.query(
          "SELECT id FROM finance_book_documents WHERE workspace_id=$1 AND voucher_id IS NOT DISTINCT FROM $2 AND partner_id IS NOT DISTINCT FROM $3 AND sha256=$4",
          [workspace, voucherId, partnerId, sha],
        )
      ).rows[0];
      if (prior) return { documentId: Number(prior.id) };
      const row = (
        await db.query(
          "INSERT INTO finance_book_documents(workspace_id,voucher_id,partner_id,filename,mime,sha256,content,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [
            workspace,
            voucherId,
            partnerId,
            file.name,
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
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to save document.",
      },
      { status: 400 },
    );
  }
}

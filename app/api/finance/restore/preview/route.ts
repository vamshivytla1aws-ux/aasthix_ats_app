import { NextResponse } from "next/server";
import { getWorkspace } from "@/lib/finance/service";
import { previewBookRestore } from "@/lib/finance/backup";
import { requireWorkspaceOwner } from "@/lib/rbac";
import type { FinanceBackupPayload } from "@/lib/finance/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const MAX_RESTORE_BYTES = 50_000_000;

export async function POST(request: Request) {
  const access = await requireWorkspaceOwner();
  if (!access.ok)
    return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_RESTORE_BYTES) {
      return NextResponse.json({ error: "Backup file exceeds 50 MB limit." }, { status: 413, headers: NO_STORE_HEADERS });
    }
    const body = JSON.parse(raw) as { backup: FinanceBackupPayload };
    const preview = await previewBookRestore(body.backup, (await getWorkspace()).id);
    return NextResponse.json({ preview }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/finance/restore/preview", error);
    return NextResponse.json({ error: "Invalid backup payload." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}

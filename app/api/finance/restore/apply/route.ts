import { NextResponse } from "next/server";
import { getWorkspace } from "@/lib/finance/service";
import { restoreBookBackup } from "@/lib/finance/backup";
import { requirePermission } from "@/lib/rbac";
import type { FinanceBackupPayload } from "@/lib/finance/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const access = await requirePermission("finance.restore");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  if (access.access.role === "employee") return NextResponse.json({error:"Forbidden"},{status:403});
  try {
    const body = (await request.json()) as { backup: FinanceBackupPayload; confirmation:string };
    const workspace = await getWorkspace();
    const result = await restoreBookBackup(body.backup,workspace.id,access.access.user_id,body.confirmation);
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Restore failed" }, { status: 400 });
  }
}

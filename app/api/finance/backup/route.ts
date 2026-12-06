import { NextResponse } from "next/server";
import { getWorkspace } from "@/lib/finance/service";
import { exportBookBackup } from "@/lib/finance/backup";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const access = await requirePermission("finance.restore");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  if (access.access.role === "employee") return NextResponse.json({error:"Forbidden"},{status:403});
  try {
    const workspace = await getWorkspace();
    const backup = await exportBookBackup(workspace.id);
    return NextResponse.json({ backup }, {headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed" }, { status: 500 });
  }
}

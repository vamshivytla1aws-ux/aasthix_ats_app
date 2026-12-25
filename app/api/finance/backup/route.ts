import { NextResponse } from "next/server";
import { getWorkspace } from "@/lib/finance/service";
import { exportBookBackup } from "@/lib/finance/backup";
import { requireWorkspaceOwner } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET() {
  const access = await requireWorkspaceOwner();
  if (!access.ok)
    return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  try {
    const workspace = await getWorkspace();
    const backup = await exportBookBackup(workspace.id);
    return NextResponse.json({ backup }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/backup", error);
    return NextResponse.json({ error: "Failed to export Finance backup." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

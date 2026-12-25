import { NextResponse } from "next/server";
import { getWorkspace, listImportBatches } from "@/lib/finance/service";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET() {
  const access = await requirePermission("finance.view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const workspace = await getWorkspace();
    const batches = await listImportBatches(workspace.id);
    return NextResponse.json({ batches }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/batches", error);
    return NextResponse.json({ error: "Failed to load import batches." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

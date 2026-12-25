import { NextResponse } from "next/server";
import { createPartner, getWorkspace, listPartners, updatePartner } from "@/lib/finance/service";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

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
    const partners = await listPartners(workspace.id);
    return NextResponse.json({ partners }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/partners", error);
    return NextResponse.json({ error: "Failed to load partners." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const body = (await request.json()) as {
      name: string;
      email?: string | null;
      roleLabel?: string | null;
      joinedAt?: string | null;
    };
    const workspace = await getWorkspace();
    const partner = await createPartner({
      workspaceId: workspace.id,
      name: body.name,
      email: body.email,
      roleLabel: body.roleLabel,
      joinedAt: body.joinedAt ?? null,
    });
    return NextResponse.json({ partner }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/finance/partners", error);
    return NextResponse.json({ error: "Unable to create partner." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const body = (await request.json()) as {
      id: number;
      name: string;
      email?: string | null;
      roleLabel?: string | null;
      isActive?: boolean;
    };
    const id = parsePositiveInt(body.id);
    if (!id) return NextResponse.json({ error: "Valid partner id is required." }, { status: 400, headers: NO_STORE_HEADERS });
    const workspace = await getWorkspace();
    const partner = await updatePartner({
      id,
      workspaceId: workspace.id,
      name: body.name,
      email: body.email,
      roleLabel: body.roleLabel,
      isActive: body.isActive,
    });
    return NextResponse.json({ partner }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("PUT /api/finance/partners", error);
    return NextResponse.json({ error: "Unable to update partner." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}

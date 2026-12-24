import { NextResponse } from "next/server";
import { getAuthAccess } from "@/lib/rbac";
import { getWorkspaceLayout, updateWorkspaceLayout } from "@/lib/workspace/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const layout = await getWorkspaceLayout(access.user_id);
    return NextResponse.json({ layout });
  } catch (error) {
    console.error("GET /api/workspace/layout", error);
    return NextResponse.json({ error: "Failed to load workspace layout" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const raw = await request.json().catch(() => null);
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const modules = body.modules && typeof body.modules === "object" && !Array.isArray(body.modules)
      ? (body.modules as Record<string, unknown>)
      : {};
    const rawDash = body.dashboard && typeof body.dashboard === "object" && !Array.isArray(body.dashboard)
      ? (body.dashboard as { widgets?: unknown; hidden_widgets?: unknown })
      : {};
    const dashboard = {
      widgets: Array.isArray(rawDash.widgets) ? (rawDash.widgets as string[]) : [],
      hidden_widgets: Array.isArray(rawDash.hidden_widgets) ? (rawDash.hidden_widgets as string[]) : [],
    };
    const layout = await updateWorkspaceLayout(access.user_id, modules, dashboard);
    return NextResponse.json({ layout });
  } catch (error) {
    console.error("PUT /api/workspace/layout", error);
    return NextResponse.json({ error: "Failed to update workspace layout" }, { status: 500 });
  }
}

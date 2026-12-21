import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess, requirePermission } from "@/lib/rbac";
import {
  createPerformanceGoal,
  createPerformanceCycle,
  listPeerFeedback,
  listPerformanceCycles,
  listPerformanceGoals,
  listPerformanceReviews,
  upsertPeerFeedback,
  upsertPerformanceReview,
} from "@/lib/hrms/performance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (
    access.role !== "admin" &&
    !access.permissions["performance.view_all"] &&
    !access.permissions["performance.view_team"] &&
    !access.permissions["performance.view_self"]
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const url = new URL(request.url);
  const cycleId = Number(url.searchParams.get("cycleId") || 0);
  const [cycles, reviews] = await Promise.all([
    listPerformanceCycles(),
    listPerformanceReviews({
      actorUserId: access.user_id,
      role: access.role,
      cycleId: Number.isFinite(cycleId) && cycleId > 0 ? cycleId : undefined,
      permissions: access.permissions,
    }),
    
  ]);
  const [goals, peerFeedback] = await Promise.all([
    listPerformanceGoals(
      Number.isFinite(cycleId) && cycleId > 0 ? cycleId : undefined,
      { actorUserId: access.user_id, role: access.role, permissions: access.permissions },
    ),
    listPeerFeedback({
      actorUserId: access.user_id,
      role: access.role,
      cycleId: Number.isFinite(cycleId) && cycleId > 0 ? cycleId : undefined,
      permissions: access.permissions,
    }),
  ]);
  return NextResponse.json({ cycles, reviews, goals, peerFeedback });
}

export async function POST(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as
    | {
        mode?: "cycle" | "goal" | "review" | "self_review" | "manager_review" | "peer_feedback";
        name?: string;
        startDate?: string;
        endDate?: string;
        cycleId?: number;
        employeeId?: number;
        title?: string;
        description?: string;
        weightPercent?: number;
        selfReview?: Record<string, unknown>;
        managerReview?: Record<string, unknown>;
        hrReview?: Record<string, unknown>;
        rating?: number | null;
        recommendation?: string | null;
        status?: string;
        relationship?: "peer" | "direct_report" | "cross_functional" | "manager";
        strengths?: string;
        growthAreas?: string;
      }
    | null;
  if (!body) return NextResponse.json({ error: "Invalid payload." }, { status: 400 });

  // Staged self-review: employees can submit their own self review.
  if (body.mode === "self_review") {
    const canSelf =
      access.role === "admin" ||
      access.permissions["performance.view_self"] === true ||
      access.permissions["performance.manage"] === true;
    if (!canSelf) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!Number(body.cycleId)) return NextResponse.json({ error: "cycleId is required." }, { status: 400 });
    const id = await upsertPerformanceReview({
      cycleId: Number(body.cycleId),
      employeeId: access.user_id,
      selfReview: body.selfReview || {},
      status: "submitted",
      actorUserId: access.user_id,
    });
    return NextResponse.json({ id, operation_status: "success", user_message: "Self review submitted." });
  }

  // 360° Peer Feedback: any employee with performance.view_self can provide peer feedback on colleagues.
  if (body.mode === "peer_feedback") {
    const canView =
      access.role === "admin" ||
      access.permissions["performance.view_self"] === true ||
      access.permissions["performance.manage"] === true;
    if (!canView) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!Number(body.cycleId) || !Number(body.employeeId)) {
      return NextResponse.json({ error: "cycleId and employeeId are required." }, { status: 400 });
    }
    try {
      const rel = ["peer", "direct_report", "cross_functional", "manager"].includes(String(body.relationship || ""))
        ? (body.relationship as "peer" | "direct_report" | "cross_functional" | "manager")
        : "peer";
      const id = await upsertPeerFeedback({
        cycleId: Number(body.cycleId),
        employeeId: Number(body.employeeId),
        reviewerUserId: access.user_id,
        relationship: rel,
        strengths: body.strengths,
        growthAreas: body.growthAreas,
        rating: body.rating == null ? null : Number(body.rating),
      });
      return NextResponse.json({ id, operation_status: "success", user_message: "Peer feedback saved." });
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Could not save peer feedback." }, { status: 400 });
    }
  }

  // Staged manager review: allowed for performance.manage or mapped direct-report manager.
  if (body.mode === "manager_review") {
    const isFullManager =
      access.role === "admin" ||
      access.role === "workspace_owner" ||
      access.permissions["performance.manage"] === true;
    const isTeamViewer = access.permissions["performance.view_team"] === true;
    if (!isFullManager && !isTeamViewer) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (!Number(body.cycleId) || !Number(body.employeeId)) {
      return NextResponse.json({ error: "cycleId and employeeId are required." }, { status: 400 });
    }
    if (!isFullManager) {
      const check = await query(
        `SELECT 1 FROM users u
         LEFT JOIN employee_manager_map emm ON emm.user_id = u.id
         WHERE u.id = $1 AND COALESCE(u.reporting_manager_user_id, emm.manager_user_id) = $2
         LIMIT 1`,
        [Number(body.employeeId), access.user_id],
      );
      if (!check.rowCount) {
        return NextResponse.json({ error: "You can only submit manager reviews for your direct reports." }, { status: 403 });
      }
    }
    const id = await upsertPerformanceReview({
      cycleId: Number(body.cycleId),
      employeeId: Number(body.employeeId),
      managerReview: body.managerReview || {},
      rating: body.rating == null ? null : Number(body.rating),
      status: "manager_reviewed",
      actorUserId: access.user_id,
    });
    return NextResponse.json({ id, operation_status: "success", user_message: "Manager review saved." });
  }

  const auth = await requirePermission("performance.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  if (body.mode === "cycle") {
    if (!body.name?.trim() || !body.startDate || !body.endDate) {
      return NextResponse.json({ error: "Cycle name/start/end are required." }, { status: 400 });
    }
    const id = await createPerformanceCycle({
      name: body.name.trim(),
      startDate: body.startDate,
      endDate: body.endDate,
      actorUserId: auth.access.user_id,
    });
    return NextResponse.json({ id, operation_status: "success", user_message: "Performance cycle created." });
  }

  if (body.mode === "goal") {
    if (!Number(body.cycleId) || !Number(body.employeeId) || !body.title?.trim() || !body.description?.trim()) {
      return NextResponse.json({ error: "cycleId, employeeId, title and description are required." }, { status: 400 });
    }
    const id = await createPerformanceGoal({
      cycleId: Number(body.cycleId),
      employeeId: Number(body.employeeId),
      title: body.title.trim(),
      description: body.description.trim(),
      weightPercent: Number(body.weightPercent ?? 0),
      actorUserId: auth.access.user_id,
    });
    return NextResponse.json({ id, operation_status: "success", user_message: "Performance goal created." });
  }

  if (!Number(body.cycleId) || !Number(body.employeeId)) {
    return NextResponse.json({ error: "cycleId and employeeId are required for review." }, { status: 400 });
  }
  const id = await upsertPerformanceReview({
    cycleId: Number(body.cycleId),
    employeeId: Number(body.employeeId),
    selfReview: body.selfReview || {},
    managerReview: body.managerReview || {},
    hrReview: body.hrReview || {},
    rating: body.rating == null ? null : Number(body.rating),
    recommendation: body.recommendation || null,
    status: body.status || "submitted",
    actorUserId: auth.access.user_id,
  });
  return NextResponse.json({ id, operation_status: "success", user_message: "Performance review saved." });
}

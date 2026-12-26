import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import {
  getCandidateWhatsAppThread,
  sendCandidateWhatsAppReply,
  sendCandidateWhatsAppTemplate,
  updateCandidateWhatsAppOptIn,
} from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

async function canAccessCandidate(candidateId: number, userId: number): Promise<boolean> {
  const res = await query(
    `SELECT 1 FROM candidates c WHERE c.id = $1 AND ${candidateAccessPredicate("c", "$2")} LIMIT 1`,
    [candidateId, userId]
  );
  return (res.rowCount || 0) > 0;
}

export async function GET(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("candidates.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const candidateId = parsePositiveInt(context.params.id);
  if (!candidateId) return NextResponse.json({ error: "Invalid candidate id" }, { status: 400, headers: NO_STORE });

  if (!(await canAccessCandidate(candidateId, auth.access.user_id))) {
    return NextResponse.json({ error: "Candidate not found" }, { status: 404, headers: NO_STORE });
  }

  try {
    const data = await getCandidateWhatsAppThread(candidateId);
    if (!data.candidate) {
      return NextResponse.json({ error: "Candidate not found" }, { status: 404, headers: NO_STORE });
    }
    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01" || (err as { code?: string })?.code === "42703") {
      return NextResponse.json(
        { error: "WhatsApp migration 0140 has not been applied yet.", migration_required: true },
        { status: 503, headers: NO_STORE }
      );
    }
    console.error("GET /api/candidates/[id]/whatsapp", err);
    return NextResponse.json({ error: "Failed to load WhatsApp thread" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("candidates.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const candidateId = parsePositiveInt(context.params.id);
  if (!candidateId) return NextResponse.json({ error: "Invalid candidate id" }, { status: 400, headers: NO_STORE });

  if (!(await canAccessCandidate(candidateId, auth.access.user_id))) {
    return NextResponse.json({ error: "Candidate not found" }, { status: 404, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as {
    mode?: unknown;
    templateKey?: unknown;
    bodyParams?: unknown;
    body?: unknown;
    applicationId?: unknown;
  } | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE });
  }

  const applicationId = body.applicationId != null ? parsePositiveInt(body.applicationId) : null;
  if (applicationId) {
    const appCheck = await query(
      `SELECT 1 FROM applications WHERE id = $1 AND candidate_id = $2 LIMIT 1`,
      [applicationId, candidateId]
    );
    if (appCheck.rowCount === 0) {
      return NextResponse.json(
        { error: "Application does not belong to this candidate." },
        { status: 400, headers: NO_STORE }
      );
    }
  }
  const mode = body.mode === "text" ? "text" : "template";

  try {
    if (mode === "text") {
      const text = typeof body.body === "string" ? body.body : "";
      const res = await sendCandidateWhatsAppReply({
        candidateId,
        applicationId,
        body: text,
        actorUserId: auth.access.user_id,
      });
      if (!res.ok) {
        return NextResponse.json({ error: res.error, code: res.code }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json({ ok: true, message: res.message }, { status: 201, headers: NO_STORE });
    }

    const templateKey = typeof body.templateKey === "string" ? body.templateKey.trim() : "";
    if (!templateKey || templateKey.length > 80) {
      return NextResponse.json({ error: "templateKey is required" }, { status: 400, headers: NO_STORE });
    }
    const bodyParams = Array.isArray(body.bodyParams)
      ? body.bodyParams.slice(0, 20).map((p) => String(p ?? ""))
      : [];

    const res = await sendCandidateWhatsAppTemplate({
      candidateId,
      applicationId,
      templateKey,
      bodyParams,
      actorUserId: auth.access.user_id,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error, code: res.code }, { status: res.status, headers: NO_STORE });
    }
    return NextResponse.json({ ok: true, message: res.message }, { status: 201, headers: NO_STORE });
  } catch (err) {
    console.error("POST /api/candidates/[id]/whatsapp", err);
    return NextResponse.json({ error: "Failed to send WhatsApp message" }, { status: 500, headers: NO_STORE });
  }
}

export async function PATCH(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("candidates.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const candidateId = parsePositiveInt(context.params.id);
  if (!candidateId) return NextResponse.json({ error: "Invalid candidate id" }, { status: 400, headers: NO_STORE });

  if (!(await canAccessCandidate(candidateId, auth.access.user_id))) {
    return NextResponse.json({ error: "Candidate not found" }, { status: 404, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as { optIn?: unknown } | null;
  if (typeof body?.optIn !== "boolean") {
    return NextResponse.json({ error: "optIn boolean is required" }, { status: 400, headers: NO_STORE });
  }

  try {
    const res = await updateCandidateWhatsAppOptIn({
      candidateId,
      optIn: body.optIn,
      actorUserId: auth.access.user_id,
      source: "recruiter_manual",
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error || "Failed to update opt-in" }, { status: 404, headers: NO_STORE });
    }
    return NextResponse.json({ ok: true, whatsapp_opt_in: body.optIn }, { headers: NO_STORE });
  } catch (err) {
    console.error("PATCH /api/candidates/[id]/whatsapp", err);
    return NextResponse.json({ error: "Failed to update WhatsApp preference" }, { status: 500, headers: NO_STORE });
  }
}

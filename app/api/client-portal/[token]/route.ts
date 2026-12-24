import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { hashOpaqueToken } from "@/lib/portalToken";
import { isPortalActiveJobSql, isPortalActiveStageSql } from "@/lib/clients/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_WINDOW_MS = 60_000;
const GET_LIMIT = 60;
const POST_LIMIT = 20;
const MAX_BUCKETS = 5_000;
const rateBuckets = new Map<string, number[]>();

function clientIpFromRequest(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64) || "unknown";
  return (request.headers.get("x-real-ip") || "unknown").trim().slice(0, 64) || "unknown";
}

function checkRateLimit(bucketKey: string, limit: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (rateBuckets.size > MAX_BUCKETS) {
    for (const [k, stamps] of rateBuckets) {
      if (!stamps.length || now - stamps[stamps.length - 1] > RATE_WINDOW_MS) {
        rateBuckets.delete(k);
      }
    }
    if (rateBuckets.size > MAX_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey) rateBuckets.delete(oldestKey);
    }
  }
  const existing = (rateBuckets.get(bucketKey) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (existing.length >= limit) {
    rateBuckets.set(bucketKey, existing);
    const retryAfterSec = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - existing[0])) / 1000));
    return { allowed: false, retryAfterSec };
  }
  existing.push(now);
  rateBuckets.set(bucketKey, existing);
  return { allowed: true, retryAfterSec: 0 };
}

async function loadActiveInvite(rawToken: string) {
  if (!rawToken || rawToken.length < 16) return null;
  const hash = hashOpaqueToken(rawToken);
  const res = await query(
    `SELECT i.id, i.client_id, i.label, i.expires_at, v.name AS client_name
     FROM client_portal_invites i
     JOIN vendors v ON v.id = i.client_id
     WHERE i.token_hash = $1
       AND i.revoked_at IS NULL
       AND i.expires_at > NOW()
     LIMIT 1`,
    [hash]
  );
  return res.rows[0] || null;
}

export async function GET(request: Request, { params }: { params: { token: string } }) {
  const ip = clientIpFromRequest(request);
  const tokenPrefix = String(params.token || "").slice(0, 12);
  const rate = checkRateLimit(`get:${ip}:${tokenPrefix}`, GET_LIMIT);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), "Cache-Control": "no-store" } }
    );
  }

  try {
    const invite = await loadActiveInvite(params.token);
    if (!invite) {
      return NextResponse.json({ error: "This client portal link is invalid, revoked, or expired." }, { status: 404 });
    }
    const [jobsRes, subRes] = await Promise.all([
      query(
        `SELECT j.id, j.title, j.location, j.status, j.employment_type, j.open_positions
         FROM jobs j
         WHERE j.vendor_id = $1
           AND ${isPortalActiveJobSql("j")}
         ORDER BY j.created_at DESC`,
        [invite.client_id]
      ),
      query(
        `SELECT
           a.id AS application_id,
           a.stage,
           a.updated_at,
           j.id AS job_id,
           j.title AS job_title,
           ('Candidate #' || c.id::text) AS candidate_name,
           c.location AS candidate_location,
           c.skills AS candidate_skills,
           f.decision AS client_decision,
           f.comment AS client_comment,
           f.reviewer_name AS client_reviewer_name
         FROM applications a
         JOIN jobs j ON j.id = a.job_id
         JOIN candidates c ON c.id = a.candidate_id
         LEFT JOIN client_portal_feedback f ON f.invite_id = $2 AND f.application_id = a.id
         WHERE j.vendor_id = $1
           AND ${isPortalActiveJobSql("j")}
           AND ${isPortalActiveStageSql("a")}
         ORDER BY a.updated_at DESC
         LIMIT 100`,
        [invite.client_id, invite.id]
      ),
    ]);
    return NextResponse.json(
      {
        client_name: invite.client_name,
        label: invite.label,
        expires_at: invite.expires_at,
        privacy_mode: "masked",
        jobs: jobsRes.rows || [],
        submissions: subRes.rows || [],
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("GET /api/client-portal/[token]", err);
    return NextResponse.json({ error: "Failed to load portal." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { token: string } }) {
  const ip = clientIpFromRequest(request);
  const tokenPrefix = String(params.token || "").slice(0, 12);
  const rate = checkRateLimit(`post:${ip}:${tokenPrefix}`, POST_LIMIT);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many submissions. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), "Cache-Control": "no-store" } }
    );
  }

  try {
    const invite = await loadActiveInvite(params.token);
    if (!invite) {
      return NextResponse.json({ error: "This client portal link is invalid, revoked, or expired." }, { status: 404 });
    }
    const body = (await request.json().catch(() => null)) as {
      application_id?: number;
      decision?: string;
      comment?: string;
      reviewer_name?: string;
    } | null;
    const appId = Number(body?.application_id || 0);
    const decision = String(body?.decision || "").toLowerCase();
    if (!Number.isInteger(appId) || appId <= 0 || !["shortlist", "hold", "reject"].includes(decision)) {
      return NextResponse.json(
        { error: "Valid application_id and decision (shortlist/hold/reject) are required." },
        { status: 400 }
      );
    }
    const ownsApp = await query(
      `SELECT 1
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1
         AND j.vendor_id = $2
         AND ${isPortalActiveJobSql("j")}
         AND ${isPortalActiveStageSql("a")}
       LIMIT 1`,
      [appId, invite.client_id]
    );
    if (!ownsApp.rowCount) {
      return NextResponse.json({ error: "Active application not found for this client." }, { status: 404 });
    }
    await query(
      `INSERT INTO client_portal_feedback (invite_id, application_id, decision, comment, reviewer_name, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (invite_id, application_id)
       DO UPDATE SET
         decision = EXCLUDED.decision,
         comment = EXCLUDED.comment,
         reviewer_name = EXCLUDED.reviewer_name,
         updated_at = NOW()`,
      [
        invite.id,
        appId,
        decision,
        body?.comment ? String(body.comment).trim().slice(0, 1000) : null,
        body?.reviewer_name ? String(body.reviewer_name).trim().slice(0, 120) : null,
      ]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/client-portal/[token]", err);
    return NextResponse.json({ error: "Failed to save feedback." }, { status: 500 });
  }
}

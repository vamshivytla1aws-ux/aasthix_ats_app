import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { CAREERS_APPLICATION_SOURCE } from "@/lib/careersPublisher";
import { currentInterviewAlert } from "@/lib/currentInterviewAlert";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_QUERY_LEN = 100;
const SYNC_TTL_MS = 120_000;
const ACTIVE_JOB_FILTER = "LOWER(COALESCE(j.status, 'Open')) NOT IN ('closed', 'filled', 'on hold', 'draft')";

const lastAlertSyncByUser = new Map<number, number>();

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function shouldSyncAlertsForUser(userId: number, force: boolean): boolean {
  const now = Date.now();
  if (lastAlertSyncByUser.size > 500) {
    for (const [uid, ts] of lastAlertSyncByUser.entries()) {
      if (now - ts >= SYNC_TTL_MS) lastAlertSyncByUser.delete(uid);
    }
  }
  const prev = lastAlertSyncByUser.get(userId);
  if (!force && prev && now - prev < SYNC_TTL_MS) return false;
  lastAlertSyncByUser.set(userId, now);
  return true;
}

type AlertRow = {
  id: number;
  type: string;
  message: string;
  created_at: string;
  status: "unread" | "read" | "expired";
  expires_at: string | null;
};

async function syncUserAlerts(userId: number, hasAllScope: boolean, hasTeam: boolean) {
  const appScope = hasAllScope ? "TRUE" : applicationAccessPredicate("a", "$1", hasTeam);
  await Promise.all([
    query(
      `
      INSERT INTO alerts (user_id, application_id, type, message, status, expires_at)
      SELECT
        $1,
        a.id,
        'careers_apply',
        'New candidate applied for ' || COALESCE(j.title, 'this role'),
        'unread',
        NOW() + INTERVAL '30 days'
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      WHERE COALESCE(a.source, 'UI') = $2
        AND a.created_at >= NOW() - INTERVAL '30 days'
        AND ${appScope}
        AND NOT EXISTS (
          SELECT 1
          FROM alerts existing
          WHERE existing.user_id = $1
            AND existing.application_id = a.id
            AND existing.type = 'careers_apply'
        )
      ON CONFLICT (user_id, application_id, type) DO NOTHING
      `,
      [userId, CAREERS_APPLICATION_SOURCE]
    ),
    query(
      `
      INSERT INTO alerts (user_id, application_id, type, message, status, expires_at)
      SELECT
        $1,
        a.id,
        CASE
          WHEN a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW() THEN 'ongoing'
          ELSE 'upcoming'
        END,
        CASE
          WHEN a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW()
            THEN 'Interview in progress: ' || COALESCE(c.full_name, 'Candidate')
          ELSE 'Interview in ' || GREATEST(0, ROUND(EXTRACT(EPOCH FROM (a.interview_datetime - NOW())) / 60))::int::text || ' mins: ' || COALESCE(c.full_name, 'Candidate')
        END,
        'unread',
        a.interview_datetime + INTERVAL '1 hour'
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      WHERE ${appScope}
        AND ${ACTIVE_JOB_FILTER}
        AND a.stage = 'Interview'
        AND a.interview_scheduled = TRUE
        AND a.interview_datetime IS NOT NULL
        AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
        AND COALESCE(a.interview_no_show, FALSE) = FALSE
        AND (
          a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW()
          OR a.interview_datetime BETWEEN NOW() AND (NOW() + INTERVAL '1 hour')
        )
      ON CONFLICT (user_id, application_id, type)
      DO UPDATE SET
        message = EXCLUDED.message,
        status = CASE WHEN alerts.expires_at IS DISTINCT FROM EXCLUDED.expires_at THEN 'unread' ELSE alerts.status END,
        read_at = CASE WHEN alerts.expires_at IS DISTINCT FROM EXCLUDED.expires_at THEN NULL ELSE alerts.read_at END,
        created_at = CASE WHEN alerts.expires_at IS DISTINCT FROM EXCLUDED.expires_at THEN NOW() ELSE alerts.created_at END,
        expires_at = EXCLUDED.expires_at
      `,
      [userId]
    ),
  ]);
}

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("alerts.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;
    const roleLower = String(user.role || "").toLowerCase();
    const hasAllScope =
      roleLower === "workspace_owner" ||
      roleLower === "owner" ||
      user.access_scope === "all";
    const canViewClients = roleLower === "workspace_owner" || roleLower === "owner" || user.permissions["vendors.view"] === true;

    const url = new URL(request.url);
    const forceSync = ["1", "true"].includes((url.searchParams.get("refresh") || "").toLowerCase());
    const hasTeam = await hasJobTeamTable();

    if (shouldSyncAlertsForUser(user.user_id, forceSync)) {
      await syncUserAlerts(user.user_id, hasAllScope, hasTeam).catch((error) => {
        lastAlertSyncByUser.delete(user.user_id);
        console.error("syncUserAlerts failed", error);
      });
    }

    const requestedStatus = (url.searchParams.get("status") || "unread").trim().toLowerCase();
    const statusParam = ["all", "read", "expired"].includes(requestedStatus) ? requestedStatus : "unread";
    const typeParam = (url.searchParams.get("type") || "").trim().toLowerCase();
    const qRaw = (url.searchParams.get("q") || "").trim().slice(0, MAX_QUERY_LEN);
    const likePattern = qRaw ? `%${escapeLike(qRaw)}%` : "";
    const limitRaw = Number(url.searchParams.get("limit") || 50);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50;

    const readScope = hasAllScope ? "TRUE" : `(al.application_id IS NULL OR ${applicationAccessPredicate("app", "$1", hasTeam)})`;

    const unreadCountRes = await query(
      `
      SELECT COUNT(*)::int AS count
      FROM alerts al
      LEFT JOIN applications app ON app.id = al.application_id
      WHERE al.user_id = $1
        AND al.status = 'unread'
        AND (al.expires_at IS NULL OR al.expires_at > NOW())
        AND ${currentInterviewAlert("al", "app")}
        AND ${readScope}
      `,
      [user.user_id]
    );

    let renewalUnread = 0;
    if (canViewClients) {
      try {
        const renewalUnreadRes = await query(
          `
          SELECT COUNT(*)::int AS count
          FROM client_renewal_alerts
          WHERE user_id = $1
            AND status = 'unread'
          `,
          [user.user_id]
        );
        renewalUnread = Number(renewalUnreadRes.rows?.[0]?.count ?? 0);
      } catch (error: unknown) {
        if ((error as { code?: string })?.code !== "42P01") throw error;
      }
    }

    const unreadCount = Number(unreadCountRes.rows?.[0]?.count ?? 0) + renewalUnread;

    const where: string[] = ["al.user_id = $1", readScope];
    if (statusParam === "unread") where.push(currentInterviewAlert("al", "app"));
    const params: unknown[] = [user.user_id];
    if (statusParam !== "all") {
      params.push(statusParam);
      where.push(`al.status = $${params.length}`);
    }
    if (
      typeParam === "ongoing" ||
      typeParam === "upcoming" ||
      typeParam === "careers_apply" ||
      typeParam === "interview_complete" ||
      typeParam === "renewal" ||
      typeParam === "whatsapp_reply" ||
      typeParam === "offer_approval_needed" ||
      typeParam === "offer_approved" ||
      typeParam === "offer_rejected" ||
      typeParam === "offer_signed" ||
      typeParam === "offer_declined" ||
      typeParam === "offer_expired"
    ) {
      params.push(typeParam);
      where.push(`al.type = $${params.length}`);
    }
    if (likePattern) {
      params.push(likePattern);
      where.push(`al.message ILIKE $${params.length} ESCAPE '\\'`);
    }
    if (statusParam !== "expired" && statusParam !== "all") {
      where.push(`(al.expires_at IS NULL OR al.expires_at > NOW())`);
    }
    params.push(limit);

    const alertsRes = await query(
      `
      SELECT
        al.id,
        al.type,
        al.message,
        al.created_at,
        al.status,
        al.expires_at,
        al.application_id,
        app.candidate_id,
        NULL::bigint AS client_id
      FROM alerts al
      LEFT JOIN applications app ON app.id = al.application_id
      WHERE ${where.join(" AND ")}
      ORDER BY al.created_at DESC
      LIMIT $${params.length}
      `,
      params
    );

    let renewalRows: AlertRow[] = [];
    if (canViewClients && (!typeParam || typeParam === "renewal")) {
      try {
        const renewalRes = await query(
          `
          SELECT
            id + 1000000000 AS id,
            'renewal'::text AS type,
            message,
            created_at,
            status,
            NULL::timestamptz AS expires_at,
            NULL::bigint AS application_id,
            NULL::bigint AS candidate_id,
            client_id
          FROM client_renewal_alerts
          WHERE user_id = $1
            AND ($2 = 'all' OR status = $2)
            AND ($4 = '' OR message ILIKE $4 ESCAPE '\\')
          ORDER BY created_at DESC
          LIMIT $3
          `,
          [user.user_id, statusParam, limit, likePattern]
        );
        renewalRows = renewalRes.rows as AlertRow[];
      } catch (error: unknown) {
        if ((error as { code?: string })?.code !== "42P01") throw error;
      }
    }

    const merged = [...(alertsRes.rows as AlertRow[]), ...renewalRows]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);

    return NextResponse.json({ alerts: merged, unreadCount }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Error fetching alerts", error);
    return NextResponse.json({ error: "Failed to fetch alerts" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requirePermission("alerts.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;
    const roleLower = String(user.role || "").toLowerCase();
    const canViewClients = roleLower === "workspace_owner" || roleLower === "owner" || user.permissions["vendors.view"] === true;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const { id, ids, mark_all } = body as { id?: number | string; ids?: Array<number | string>; mark_all?: boolean };

    if (mark_all === true) {
      await query(
        `UPDATE alerts SET read_at = NOW(), status = 'read' WHERE user_id = $1 AND status = 'unread'`,
        [user.user_id]
      );
      if (canViewClients) {
        try {
          await query(
            `UPDATE client_renewal_alerts SET read_at = NOW(), status = 'read' WHERE user_id = $1 AND status = 'unread'`,
            [user.user_id]
          );
        } catch (error: unknown) {
          if ((error as { code?: string })?.code !== "42P01") {
            console.error("Error marking client_renewal_alerts read", error);
          }
        }
      }
      return NextResponse.json(
        {
          ok: true,
          mark_all: true,
          operation_status: "success",
          user_message: "All alerts marked as read.",
          trace_id: `alerts-read-all-${Date.now()}`,
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    const singleId = id !== undefined && id !== null ? Number(id) : null;
    const listIds = Array.isArray(ids) ? ids.map((x) => Number(x)).filter((x) => Number.isFinite(x)) : [];
    const idList = (singleId !== null && Number.isFinite(singleId) ? [singleId] : []).concat(listIds);
    const distinctIds = Array.from(new Set(idList)).filter((x) => Number.isFinite(x));

    if (distinctIds.length === 0) {
      return NextResponse.json(
        {
          error: "id is required",
          operation_status: "blocked",
          user_message: "Select at least one alert to update.",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const appAlertIds = distinctIds.filter((x) => x < 1000000000);
    const renewalIds = distinctIds.filter((x) => x >= 1000000000).map((x) => x - 1000000000);
    const updatedIds: number[] = [];

    if (appAlertIds.length > 0) {
      const updated = await query(
        `
        UPDATE alerts
        SET read_at = NOW(),
            status = 'read'
        WHERE id = ANY($1)
          AND user_id = $2
        RETURNING id
        `,
        [appAlertIds, user.user_id]
      );
      updatedIds.push(...updated.rows.map((r: { id: number }) => Number(r.id)));
    }

    if (canViewClients && renewalIds.length > 0) {
      try {
        const renewalUpdated = await query(
          `
          UPDATE client_renewal_alerts
          SET read_at = NOW(),
              status = 'read'
          WHERE id = ANY($1)
            AND user_id = $2
            AND status = 'unread'
          RETURNING id
          `,
          [renewalIds, user.user_id]
        );
        updatedIds.push(...renewalUpdated.rows.map((r: { id: number }) => Number(r.id) + 1000000000));
      } catch (error: unknown) {
        if ((error as { code?: string })?.code !== "42P01") throw error;
      }
    }

    return NextResponse.json(
      {
        ok: true,
        ids: updatedIds,
        operation_status: "success",
        user_message: updatedIds.length > 1 ? `${updatedIds.length} alerts marked as read.` : "Alert marked as read.",
        trace_id: `alerts-read-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("Error marking alerts as read", error);
    return NextResponse.json(
      {
        error: "Failed to update alerts",
        operation_status: "error",
        user_message: "Could not update alert status.",
        hint: "Retry in a few seconds.",
        trace_id: `alerts-read-${Date.now()}`,
      },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

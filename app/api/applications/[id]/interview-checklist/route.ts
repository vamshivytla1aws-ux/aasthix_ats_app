import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, applicationEditPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { writeAuditLog } from "@/lib/auditLog";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_ITEMS = 200;
const MAX_NOTES_LEN = 2000;

async function assertApplicationAccess(appId: number, userId: number, forEdit = false): Promise<{ job_id: number } | null> {
  const hasTeam = await hasJobTeamTable();
  const pred = forEdit ? applicationEditPredicate("a", "$2", hasTeam) : applicationAccessPredicate("a", "$2", hasTeam);
  const appRes = await query(
    `SELECT a.id, a.job_id FROM applications a WHERE a.id = $1 AND (${pred}) LIMIT 1`,
    [appId, userId]
  );
  if (appRes.rowCount === 0) return null;
  return { job_id: Number(appRes.rows[0].job_id) };
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("pipeline.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;
    const appId = parsePositiveInt(params.id);
    if (!appId) return NextResponse.json({ error: "Invalid application id" }, { status: 400, headers: NO_STORE_HEADERS });

    const access = await assertApplicationAccess(appId, user.user_id, false);
    if (!access) return NextResponse.json({ error: "Application not found" }, { status: 404, headers: NO_STORE_HEADERS });

    let rows;
    try {
      rows = await query(
        `SELECT
           q.id AS question_id,
           q.category,
           q.question,
           q.sort_order,
           COALESCE(f.asked, FALSE) AS asked,
           f.notes,
           f.rating
         FROM job_interview_questions q
         LEFT JOIN application_interview_question_feedback f
           ON f.question_id = q.id
          AND f.application_id = $1
         WHERE q.job_id = $2
         ORDER BY q.category, q.sort_order, q.id`,
        [appId, access.job_id]
      );
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === "42703") {
        rows = await query(
          `SELECT
             q.id AS question_id,
             q.category,
             q.question,
             q.sort_order,
             COALESCE(f.asked, FALSE) AS asked,
             f.notes,
             NULL::smallint AS rating
           FROM job_interview_questions q
           LEFT JOIN application_interview_question_feedback f
             ON f.question_id = q.id
            AND f.application_id = $1
           WHERE q.job_id = $2
           ORDER BY q.category, q.sort_order, q.id`,
          [appId, access.job_id]
        );
      } else throw e;
    }

    return NextResponse.json({ checklist: rows.rows }, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") {
      return NextResponse.json({ checklist: [] }, { headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: "Failed to fetch checklist" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;
    const appId = parsePositiveInt(params.id);
    if (!appId) return NextResponse.json({ error: "Invalid application id" }, { status: 400, headers: NO_STORE_HEADERS });

    const access = await assertApplicationAccess(appId, user.user_id, true);
    if (!access) return NextResponse.json({ error: "Application not found" }, { status: 404, headers: NO_STORE_HEADERS });

    const body = await request.json().catch(() => null);
    const items = Array.isArray(body?.checklist) ? body.checklist : [];
    if (items.length > MAX_ITEMS) {
      return NextResponse.json({ error: `At most ${MAX_ITEMS} checklist items allowed.` }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const normalizedItems: Array<{ questionId: number; asked: boolean; notes: string | null; rating: number | null }> = [];
    for (const item of items) {
      const questionId = parsePositiveInt(item?.question_id);
      if (!questionId) continue;
      const asked = Boolean(item?.asked);
      const rawNotes = typeof item?.notes === "string" ? item.notes.trim() : "";
      const notes = rawNotes ? rawNotes.slice(0, MAX_NOTES_LEN) : null;
      let rating: number | null = null;
      if (item?.rating != null && item.rating !== "") {
        const n = Number(item.rating);
        if (Number.isFinite(n) && n >= 1 && n <= 5) rating = Math.round(n);
      }
      normalizedItems.push({ questionId, asked, notes, rating });
    }

    if (normalizedItems.length === 0) {
      return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
    }

    // Verify all question_ids belong to this application's job (prevents cross-job IDOR).
    const requestedIds = Array.from(new Set(normalizedItems.map((i) => i.questionId)));
    const validQRes = await query(
      `SELECT id FROM job_interview_questions WHERE job_id = $1 AND id = ANY($2::bigint[])`,
      [access.job_id, requestedIds],
    );
    const validIds = new Set((validQRes.rows as Array<{ id: number }>).map((r) => Number(r.id)));
    const validItems = normalizedItems.filter((i) => validIds.has(i.questionId));
    if (validItems.length !== requestedIds.length) {
      return NextResponse.json(
        { error: "One or more checklist questions do not belong to this job." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const item of validItems) {
        try {
          await client.query(
            `INSERT INTO application_interview_question_feedback (application_id, question_id, asked, notes, rating, updated_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (application_id, question_id)
             DO UPDATE SET
               asked = EXCLUDED.asked,
               notes = EXCLUDED.notes,
               rating = EXCLUDED.rating,
               updated_at = NOW()`,
            [appId, item.questionId, item.asked, item.notes, item.rating]
          );
        } catch (e: unknown) {
          if ((e as { code?: string })?.code === "42703") {
            await client.query(
              `INSERT INTO application_interview_question_feedback (application_id, question_id, asked, notes, updated_at)
               VALUES ($1, $2, $3, $4, NOW())
               ON CONFLICT (application_id, question_id)
               DO UPDATE SET asked = EXCLUDED.asked, notes = EXCLUDED.notes, updated_at = NOW()`,
              [appId, item.questionId, item.asked, item.notes]
            );
          } else throw e;
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "interviews.checklist.updated",
      metadata: { application_id: appId, items: validItems.length },
    }).catch(() => {});

    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Interview checklist is not enabled." }, { status: 503, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: "Failed to save checklist" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

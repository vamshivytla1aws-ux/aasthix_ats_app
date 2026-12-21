import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { hashOpaqueToken } from "@/lib/portalToken";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: { token: string } }) {
  const raw = params.token || "";
  if (raw.length < 16) return NextResponse.json({ error: "Invalid booking link." }, { status: 404 });
  const hash = hashOpaqueToken(raw);
  try {
    const res = await query(
      `SELECT l.id, l.duration_minutes, l.slot_options, l.status, l.booked_slot_at, l.expires_at,
              c.full_name AS candidate_name, j.title AS job_title, j.company AS job_company
       FROM interview_booking_links l
       JOIN applications a ON a.id = l.application_id
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       WHERE l.token_hash = $1
       LIMIT 1`,
      [hash],
    );
    const row = res.rows[0];
    if (!row) return NextResponse.json({ error: "Booking link not found." }, { status: 404 });
    const expired = new Date(String(row.expires_at)).getTime() <= Date.now();
    return NextResponse.json(
      {
        candidate_first_name: String(row.candidate_name || "").split(/\s+/)[0] || "Candidate",
        job_title: row.job_title,
        job_company: row.job_company,
        duration_minutes: row.duration_minutes,
        slots: Array.isArray(row.slot_options) ? row.slot_options : [],
        status: expired && row.status === "open" ? "expired" : row.status,
        booked_slot_at: row.booked_slot_at,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("GET /api/schedule/[token]", err);
    return NextResponse.json({ error: "Failed to load schedule." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { token: string } }) {
  const raw = params.token || "";
  if (raw.length < 16) return NextResponse.json({ error: "Invalid booking link." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { slot?: string; email?: string } | null;
  const chosenIso = body?.slot ? new Date(String(body.slot)).toISOString() : "";
  if (!chosenIso || Number.isNaN(Date.parse(chosenIso))) {
    return NextResponse.json({ error: "Select a valid time slot." }, { status: 400 });
  }

  const hash = hashOpaqueToken(raw);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query(
      `SELECT id, application_id, duration_minutes, slot_options, status, expires_at
       FROM interview_booking_links
       WHERE token_hash = $1
       FOR UPDATE`,
      [hash],
    );
    const link = locked.rows[0] as any;
    if (!link) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Booking link not found." }, { status: 404 });
    }
    if (link.status !== "open" || new Date(String(link.expires_at)).getTime() <= Date.now()) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This booking link is no longer open." }, { status: 409 });
    }
    const allowedSlots: string[] = Array.isArray(link.slot_options)
      ? link.slot_options.map((s: string) => new Date(s).toISOString())
      : [];
    if (!allowedSlots.includes(chosenIso)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Selected slot is not available." }, { status: 400 });
    }

    await client.query(
      `UPDATE interview_booking_links
       SET status = 'booked', booked_slot_at = $2::timestamptz, booked_by_email = $3
       WHERE id = $1 AND status = 'open'`,
      [link.id, chosenIso, body?.email?.trim() || null],
    );
    await client.query(
      `UPDATE applications
       SET interview_scheduled = TRUE,
           interview_datetime = $2::timestamptz,
           interview_substatus = 'scheduled',
           updated_at = NOW()
       WHERE id = $1`,
      [link.application_id, chosenIso],
    );
    await client.query("COMMIT");
    return NextResponse.json({ ok: true, booked_slot_at: chosenIso });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/schedule/[token]", err);
    return NextResponse.json({ error: "Failed to book slot." }, { status: 500 });
  } finally {
    client.release();
  }
}

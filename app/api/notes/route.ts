import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CANDIDATE_NOTE_LENGTH = 4000;

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = (await request.json().catch(() => null)) as {
      candidate_id?: number | string;
      note?: string;
    } | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const candidateId = parsePositiveInt(body.candidate_id);
    if (!candidateId) {
      return NextResponse.json({ error: "Valid candidate_id is required." }, { status: 400 });
    }

    const noteText = typeof body.note === "string" ? body.note.trim() : "";
    if (!noteText) {
      return NextResponse.json({ error: "note is required." }, { status: 400 });
    }
    if (noteText.length > MAX_CANDIDATE_NOTE_LENGTH) {
      return NextResponse.json(
        { error: `Note must be ${MAX_CANDIDATE_NOTE_LENGTH} characters or fewer.` },
        { status: 400 }
      );
    }

    const accessible = await query(
      `
      SELECT c.id
      FROM candidates c
      WHERE c.id = $1
        AND ${candidateAccessPredicate("c", "$2")}
      LIMIT 1
      `,
      [candidateId, user.user_id]
    );

    if (accessible.rowCount === 0) {
      return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    }

    const inserted = await query(
      `
      INSERT INTO candidate_notes (candidate_id, note)
      VALUES ($1, $2)
      RETURNING id, candidate_id, note, created_at
      `,
      [candidateId, noteText]
    );

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "candidate_note.created",
      metadata: {
        candidate_id: candidateId,
        note_id: Number((inserted.rows[0] as { id?: number | string })?.id || 0),
        length: noteText.length,
      },
    });

    return NextResponse.json(inserted.rows[0], { status: 201 });
  } catch (error) {
    console.error("Error creating candidate note", error);
    return NextResponse.json({ error: "Failed to create note" }, { status: 500 });
  }
}

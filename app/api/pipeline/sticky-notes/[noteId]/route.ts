import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { patchStickyNoteSchema } from "@/lib/pipelineStickyNotes/validation";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type NoteRow = {
  id: number | string;
  author_user_id: number | string;
  visibility: string;
};

async function loadNote(noteId: number): Promise<NoteRow | null> {
  const r = await query(
    `SELECT id, author_user_id, visibility FROM pipeline_board_sticky_notes WHERE id = $1 LIMIT 1`,
    [noteId]
  );
  return (r.rows[0] as NoteRow | undefined) ?? null;
}

function isElevatedNoteAdmin(role: string): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  return normalized === "admin" || normalized === "workspace_owner" || normalized === "owner";
}

function canMutateNote(user: { user_id: number; role: string }, note: NoteRow): boolean {
  if (Number(note.author_user_id) === Number(user.user_id)) return true;
  if (note.visibility === "private") return false;
  return isElevatedNoteAdmin(user.role);
}

export async function PATCH(request: Request, context: { params: { noteId: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const noteId = parsePositiveInt(context.params.noteId);
    if (!noteId) {
      return NextResponse.json({ error: "Invalid note id" }, { status: 400 });
    }

    const note = await loadNote(noteId);
    if (!note) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    if (note.visibility === "private" && Number(note.author_user_id) !== Number(user.user_id)) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    if (!canMutateNote(user, note)) {
      return NextResponse.json({ error: "Only the note author or an admin can edit this note." }, { status: 403 });
    }

    const raw = await request.json().catch(() => null);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    const parsed = patchStickyNoteSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }
    const p = parsed.data;
    if (Object.keys(p).length === 0) {
      return NextResponse.json({ error: "No fields to update" }, { status: 400 });
    }

    const sets: string[] = [];
    const vals: unknown[] = [];
    let i = 1;

    if (p.content !== undefined) {
      sets.push(`content = $${i++}`);
      vals.push(p.content);
    }
    if (p.color !== undefined) {
      sets.push(`color = $${i++}`);
      vals.push(p.color);
    }
    if (p.pos_x !== undefined) {
      sets.push(`pos_x = $${i++}`);
      vals.push(p.pos_x);
    }
    if (p.pos_y !== undefined) {
      sets.push(`pos_y = $${i++}`);
      vals.push(p.pos_y);
    }
    if (p.z_index !== undefined) {
      sets.push(`z_index = $${i++}`);
      vals.push(p.z_index);
    }
    if (p.is_pinned !== undefined) {
      sets.push(`is_pinned = $${i++}`);
      vals.push(p.is_pinned);
    }
    if (p.visibility !== undefined) {
      sets.push(`visibility = $${i++}`);
      vals.push(p.visibility);
    }
    if (p.board_column !== undefined) {
      sets.push(`board_column = $${i++}`);
      vals.push(p.board_column);
    }

    sets.push(`updated_at = NOW()`);
    const idPh = i++;
    const isAdmin = isElevatedNoteAdmin(user.role);
    vals.push(noteId, user.user_id, isAdmin);

    const sql = `
      UPDATE pipeline_board_sticky_notes
      SET ${sets.join(", ")}
      WHERE id = $${idPh}
        AND (author_user_id = $${idPh + 1} OR ($${idPh + 2}::boolean AND visibility <> 'private'))
      RETURNING
        id,
        author_user_id,
        content,
        color,
        pos_x,
        pos_y,
        z_index,
        is_pinned,
        visibility,
        board_column,
        created_at,
        updated_at
    `;

    const res = await query(sql, vals);
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    const nameRes = await query(
      `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS author_name FROM users WHERE id = $1`,
      [row.author_user_id]
    );
    const author_name = (nameRes.rows[0] as { author_name?: string } | undefined)?.author_name ?? "Unknown";

    return NextResponse.json({
      note: {
        ...row,
        id: Number(row.id),
        author_user_id: Number(row.author_user_id),
        author_name,
        can_edit: true,
      },
    });
  } catch (e) {
    console.error("PATCH /api/pipeline/sticky-notes/[noteId]", e);
    return NextResponse.json({ error: "Failed to update note" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, context: { params: { noteId: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const noteId = parsePositiveInt(context.params.noteId);
    if (!noteId) {
      return NextResponse.json({ error: "Invalid note id" }, { status: 400 });
    }

    const note = await loadNote(noteId);
    if (!note) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    if (note.visibility === "private" && Number(note.author_user_id) !== Number(user.user_id)) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    if (!canMutateNote(user, note)) {
      return NextResponse.json({ error: "Only the note author or an admin can delete this note." }, { status: 403 });
    }

    const isAdmin = isElevatedNoteAdmin(user.role);
    const del = await query(
      `DELETE FROM pipeline_board_sticky_notes
       WHERE id = $1
         AND (author_user_id = $2 OR ($3::boolean AND visibility <> 'private'))
       RETURNING id, author_user_id, visibility`,
      [noteId, user.user_id, isAdmin]
    );
    if (del.rowCount === 0) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "sticky_note.deleted",
      metadata: {
        note_id: noteId,
        author_user_id: Number(note.author_user_id),
        visibility: note.visibility,
      },
    });

    return NextResponse.json({ ok: true, id: noteId });
  } catch (e) {
    console.error("DELETE /api/pipeline/sticky-notes/[noteId]", e);
    return NextResponse.json({ error: "Failed to delete note" }, { status: 500 });
  }
}

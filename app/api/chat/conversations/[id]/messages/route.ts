import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { mentionAggregateSql, reactionAggregateSql } from "@/lib/chat/v2";
import { parsePositiveInt, sanitizeChatAttachmentUrl } from "@/lib/security";
import { escapeSqlLike, extractChatUploadFilename, readUploadMeta } from "@/lib/chat/uploadStorage";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { enqueueMention, maybeRunInlineQuestion } from "@/lib/recruitmentIntelligence/delivery";
import { dispatchRecruitmentQuestion } from "@/lib/recruitmentIntelligence/questionQueue";
import { questionStatusSql } from "@/lib/recruitmentIntelligence/chatStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type IncomingMention = { type: "user" | "candidate"; id: number; label: string };

const ALLOWED_ATTACHMENT_TYPES = new Set(["image", "file", "gif"]);

async function verifyAttachmentAccess(attachmentUrl: string, userId: number): Promise<boolean> {
  const filename = extractChatUploadFilename(attachmentUrl);
  if (!filename) return true; // External https image/GIF already validated by sanitizeChatAttachmentUrl
  const meta = await readUploadMeta(filename);
  if (meta && Number(meta.uploader_id) === Number(userId)) {
    return true;
  }
  const existing = await query(
    `SELECT 1
     FROM messages m
     JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
     WHERE m.attachment_url = $1
       AND cm.user_id = $2
       AND m.deleted_at IS NULL
     LIMIT 1`,
    [attachmentUrl, userId]
  );
  return existing.rowCount > 0;
}

/**
 * GET /api/chat/conversations/[id]/messages
 * Paginated message history for a conversation.
 */
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const memberCheck = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [convId, access.user_id]
    );
    if (!memberCheck.rowCount) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const limitRaw = Number(searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.max(1, Math.min(Math.trunc(limitRaw), 100)) : 50;
    const beforeRaw = searchParams.get("before");
    const search = (searchParams.get("search")?.trim() || "").slice(0, 200);
    const parentMessageIdParam = searchParams.get("parent_message_id");

    const qParams: (string | number)[] = [convId, access.user_id];
    let whereExtra = "";
    if (parentMessageIdParam != null) {
      const parentMessageId = parsePositiveInt(parentMessageIdParam);
      if (!parentMessageId) {
        return NextResponse.json({ error: "Invalid parent_message_id" }, { status: 400 });
      }
      qParams.push(parentMessageId);
      whereExtra += ` AND m.parent_message_id = $${qParams.length}`;
    } else {
      whereExtra += ` AND m.parent_message_id IS NULL`;
    }

    if (beforeRaw) {
      const beforeId = parsePositiveInt(beforeRaw);
      if (beforeId) {
        qParams.push(beforeId);
        whereExtra += ` AND m.id < $${qParams.length}`;
      }
    }

    if (search) {
      qParams.push(`%${escapeSqlLike(search)}%`);
      whereExtra += ` AND m.deleted_at IS NULL AND m.content ILIKE $${qParams.length} ESCAPE '\\'`;
    }

    qParams.push(limit + 1);

    const res = await query(
      `SELECT
         m.id,
         m.conversation_id,
         m.sender_id,
         CASE
           WHEN m.deleted_at IS NOT NULL THEN '[message deleted]'
           ELSE m.content
         END AS content,
         m.is_system,
         m.created_at,
         CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_type END AS attachment_type,
         CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_url END AS attachment_url,
         CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_name END AS attachment_name,
         CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_size END AS attachment_size,
         m.parent_message_id,
         m.delivery_state,
         ${questionStatusSql("$2")},
         m.edited_at,
         m.edited_by,
         m.deleted_at,
         m.deleted_by,
         (
           SELECT COUNT(*)::int
           FROM messages mr
           WHERE mr.parent_message_id = m.id
             AND mr.deleted_at IS NULL
         ) AS thread_reply_count,
         (
           SELECT MAX(mr.created_at)
           FROM messages mr
           WHERE mr.parent_message_id = m.id
             AND mr.deleted_at IS NULL
         ) AS thread_last_reply_at,
         ${mentionAggregateSql},
         ${reactionAggregateSql},
         u.full_name AS sender_name,
         u.email AS sender_email
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = $1 ${whereExtra}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $${qParams.length}`,
      qParams
    );

    const rawRows = res.rows as Array<Record<string, unknown>>;
    const hasMore = rawRows.length > limit;
    const messages = rawRows.slice(0, limit).reverse();

    return NextResponse.json(
      { messages, has_more: hasMore },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (error) {
    console.error("chat/messages GET", error);
    return NextResponse.json({ error: "Failed to load messages" }, { status: 500 });
  }
}

/**
 * POST /api/chat/conversations/[id]/messages
 * Send a message. Body: { content, attachment_type?, attachment_url?, attachment_name?, attachment_size?, mentions?, idempotency_key?, parent_message_id? }
 */
export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const memberCheck = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [convId, access.user_id]
    );
    if (!memberCheck.rowCount) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const content = String(body.content || "").trim();
    const rawAttachmentType = body.attachment_type ? String(body.attachment_type).trim().toLowerCase() : null;
    const attachmentType = rawAttachmentType && ALLOWED_ATTACHMENT_TYPES.has(rawAttachmentType) ? rawAttachmentType : null;
    const rawAttachmentUrl = body.attachment_url ? String(body.attachment_url).trim() : "";
    const attachmentUrl = rawAttachmentUrl ? sanitizeChatAttachmentUrl(rawAttachmentUrl) : null;
    if (rawAttachmentUrl && !attachmentUrl) {
      return NextResponse.json({ error: "Invalid attachment URL" }, { status: 400 });
    }
    if (attachmentUrl && !(await verifyAttachmentAccess(attachmentUrl, access.user_id))) {
      return NextResponse.json({ error: "Attachment not accessible." }, { status: 403 });
    }
    const attachmentName = body.attachment_name ? String(body.attachment_name).trim().slice(0, 180) : null;
    const attachmentSizeRaw = body.attachment_size !== undefined && body.attachment_size !== null ? Number(body.attachment_size) : null;
    const attachmentSize =
      attachmentSizeRaw !== null && Number.isFinite(attachmentSizeRaw) && attachmentSizeRaw >= 0 && attachmentSizeRaw <= 100 * 1024 * 1024
        ? Math.trunc(attachmentSizeRaw)
        : null;

    const mentionsRaw = Array.isArray(body.mentions) ? body.mentions.slice(0, 25) : [];
    const idempotencyKeyRaw = typeof body.idempotency_key === "string" ? body.idempotency_key.trim().slice(0, 128) : "";
    const idempotencyKey = idempotencyKeyRaw || null;
    const parentMessageIdRaw = body.parent_message_id;
    const parentMessageId =
      parentMessageIdRaw == null || parentMessageIdRaw === ""
        ? null
        : parsePositiveInt(parentMessageIdRaw);

    if (!content && !attachmentUrl) {
      return NextResponse.json({ error: "Content or attachment required" }, { status: 400 });
    }
    if (content.length > 4000) {
      return NextResponse.json({ error: "Message too long (max 4000 chars)" }, { status: 400 });
    }
    if (parentMessageIdRaw != null && parentMessageIdRaw !== "" && !parentMessageId) {
      return NextResponse.json({ error: "Invalid parent_message_id" }, { status: 400 });
    }

    if (parentMessageId != null) {
      const parentCheck = await query(
        `SELECT parent_message_id, deleted_at FROM messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`,
        [parentMessageId, convId]
      );
      const parentRow = parentCheck.rows[0] as { parent_message_id?: number | null; deleted_at?: string | null } | undefined;
      if (!parentRow || parentRow.deleted_at) {
        return NextResponse.json({ error: "Parent message not found in conversation" }, { status: 400 });
      }
      if (parentRow.parent_message_id != null) {
        return NextResponse.json({ error: "Nested thread replies are not supported." }, { status: 400 });
      }
    }

    const mentions = mentionsRaw
      .map((item: unknown) => {
        if (!item || typeof item !== "object") return null;
        const obj = item as Record<string, unknown>;
        const type = String(obj.type || "").toLowerCase();
        const id = parsePositiveInt(obj.id);
        const label = String(obj.label || "").trim();
        if (!["user", "candidate"].includes(type)) return null;
        if (!id || !label) return null;
        return { type: type as "user" | "candidate", id, label: label.slice(0, 120) };
      })
      .filter((item: IncomingMention | null): item is IncomingMention => Boolean(item));

    const findExistingByIdempotency = async () => {
      if (!idempotencyKey) return null;
      const dup = await query(
        `SELECT
           m.id, m.conversation_id, m.sender_id, m.content, m.is_system, m.created_at,
           m.attachment_type, m.attachment_url, m.attachment_name, m.attachment_size,
           m.parent_message_id, m.delivery_state, ${questionStatusSql("$2")},
           m.edited_at, m.edited_by, m.deleted_at, m.deleted_by
         FROM messages m
         WHERE m.conversation_id = $1 AND m.sender_id = $2 AND m.idempotency_key = $3
         LIMIT 1`,
        [convId, access.user_id, idempotencyKey]
      );
      return (dup.rows[0] as Record<string, unknown> | undefined) ?? null;
    };

    const userRes = await query(`SELECT full_name, email FROM users WHERE id = $1`, [access.user_id]);
    const user = (userRes.rows[0] as { full_name: string; email: string } | undefined) ?? { full_name: "", email: "" };

    const existing = await findExistingByIdempotency();
    if (existing) {
      return NextResponse.json({
        message: { ...existing, sender_name: user.full_name, sender_email: user.email },
      });
    }

    let msg: Record<string, unknown>;
    try {
      const msgRes = await query(
        `INSERT INTO messages (
           conversation_id, sender_id, content, attachment_type, attachment_url,
           attachment_name, attachment_size, parent_message_id, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, conversation_id, sender_id, content, is_system, created_at,
                   attachment_type, attachment_url, attachment_name, attachment_size,
                   parent_message_id, delivery_state, edited_at, edited_by, deleted_at, deleted_by`,
        [
          convId,
          access.user_id,
          content || "",
          attachmentType,
          attachmentUrl,
          attachmentName,
          attachmentSize,
          parentMessageId,
          idempotencyKey,
        ]
      );
      msg = msgRes.rows[0] as Record<string, unknown>;
    } catch (insertErr: any) {
      if (insertErr?.code === "23505" && idempotencyKey) {
        const raced = await findExistingByIdempotency();
        if (raced) {
          return NextResponse.json({
            message: { ...raced, sender_name: user.full_name, sender_email: user.email },
          });
        }
      }
      throw insertErr;
    }

    const messageId = Number(msg.id);
    if (mentions.length > 0) {
      for (const mention of mentions) {
        await query(
          `INSERT INTO message_mentions (message_id, entity_type, entity_id, label)
           VALUES ($1, $2, $3, $4)`,
          [messageId, mention.type, mention.id, mention.label]
        );
      }
    }

    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [convId]);
    await query(
      `UPDATE conversation_members SET last_read_at = NOW() WHERE conversation_id = $1 AND user_id = $2`,
      [convId, access.user_id]
    );

    const fullMessage = {
      ...msg,
      mentions,
      sender_name: user.full_name,
      sender_email: user.email,
      recruitment_question_status: undefined as "queued" | undefined,
      recruitment_phase_detail: undefined as string | undefined,
    };
    publishChatEvent(parentMessageId ? "thread.reply" : "message.created", convId, fullMessage as Record<string, unknown>);

    if (content) {
      try {
        if (await enqueueMention(convId, access, messageId, content, parentMessageId)) {
          fullMessage.recruitment_question_status = "queued";
          fullMessage.recruitment_phase_detail = "Queued…";
          void dispatchRecruitmentQuestion(convId).catch(() =>
            console.warn("Recruitment Chat will use inline/scheduled recovery")
          );
          maybeRunInlineQuestion(convId);
        }
      } catch {
        console.error("Could not queue a recruitment question");
      }
    }

    return NextResponse.json({ message: fullMessage }, { status: 201 });
  } catch (error) {
    console.error("chat/messages POST", error);
    return NextResponse.json({ error: "Failed to send message" }, { status: 500 });
  }
}

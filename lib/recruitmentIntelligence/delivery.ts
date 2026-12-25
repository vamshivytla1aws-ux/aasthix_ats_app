import type { PoolClient } from "pg";
import { query } from "../db";
import { publishChatEvent } from "../chat/realtimeBus";
import { loadUserAccess, type AuthAccess } from "../rbac";
import { refreshAlerts } from "./alerts";
import { aiAgentEnabled, runRecruitmentAgent, type ConversationTurn } from "./aiAgent";
import { boardAnswer, isRosterFollowUp } from "./board";
import { atsAnswer, boardLink, canReadAts } from "./atsRead";
import { directAtsQuestion, readBoardContext, resolveBoardQuestion, type BoardContext } from "./atsQuestion";
import { type CandidateTopic } from "./chatAi";
import { indiaTime, offsetDay } from "./domain";
import { atsDailyDelta, formatHourlyGroupText, hourlyWindowDelta, loadHourlySchedule, scheduledHourlySlot } from "./hourlySchedule";
import { candidateStatusTerm, describeInterview, isBotMention, isCandidateFollowUp, stripBotMention } from "./question";
import { canManage, canSeeAll, canUseBot, interpret, readable, report, searchCandidate, type Period, type Report } from "./report";
import { audit, botEnabled, synchronize, transaction, type Sql } from "./sync";

export const BOT_EMAIL = "recruitment-bot@aasthix.invalid";
export const audiences = ["management", "recruiting", "hourly"] as const;
const coreAudiences = ["management", "recruiting"] as const;
export type Audience = typeof audiences[number];
export const slotKeys = ["morning", "pulse-1", "pulse-2", "pulse-3", "pulse-4", "eod", "weekly", "monthly"] as const;
type SlotKey = typeof slotKeys[number];
type Slot = { slot_key: SlotKey; local_time: string; enabled: boolean };

export const slotTitle: Record<SlotKey, string> = {
  morning: "Morning follow-ups", "pulse-1": "Recruitment update", "pulse-2": "Recruitment update",
  "pulse-3": "Recruitment update", "pulse-4": "Recruitment update", eod: "End-of-day recruitment report",
  weekly: "Weekly recruitment report", monthly: "Monthly recruitment report",
};

function emitMentionStatus(
  conversationId: number,
  messageId: number,
  requesterId: number,
  status: "queued" | "working" | "answered" | "failed" | "unanswered" | null,
  extra?: { phase?: string | null; phase_detail?: string | null; error_detail?: string | null; parent_message_id?: number | null }
) {
  try {
    publishChatEvent("recruitment.status", conversationId, {
      message_id: messageId,
      requester_id: requesterId,
      status,
      phase: extra?.phase ?? null,
      phase_detail: extra?.phase_detail ?? null,
      error_detail: extra?.error_detail ?? null,
      parent_message_id: extra?.parent_message_id ?? null,
    });
  } catch {
    // Non-fatal: DB status remains authoritative for polling fallback.
  }
}

export function scheduledSlots(slots: Slot[], now: Date) {
  const { day, weekday, time } = indiaTime(now);
  if (weekday === 0 || weekday === 6) return [];
  const first = `${day.slice(0, 7)}-01`;
  const firstWeekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  const firstWorkingDay = offsetDay(first, firstWeekday === 0 ? 1 : firstWeekday === 6 ? 2 : 0);
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return slots.flatMap(slot => {
    const elapsed = minutes(time) - minutes(slot.local_time);
    if (!slot.enabled || elapsed < 0 || elapsed >= 60 ||
      (slot.slot_key === "weekly" && weekday !== 1) || (slot.slot_key === "monthly" && day !== firstWorkingDay)) return [];
    const period: Period = slot.slot_key === "weekly" ? "previous_week" : slot.slot_key === "monthly" ? "previous_month" : "today";
    return [{ key: `${day}:${slot.slot_key}`, label: slotTitle[slot.slot_key], period, slot: slot.slot_key }];
  });
}

export function groupText(result: Report, audience: Audience, label: string, recent?: number) {
  const text = [`Aasthix AI · ${label} · ${result.bounds.from}${result.bounds.to === result.bounds.from ? "" : ` to ${result.bounds.to}`} (IST)`];
  if (!result.totals || result.stale) {
    text.push("Recruitment data is unavailable or stale. Check the last successful Sheet sync in Recruitment Intelligence.");
    return text.join("\n");
  }
  const lastSync = `Sheet last synced: ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(result.lastSuccessAt!))} IST`;
  if (audience === "recruiting") {
    text.push("Open your authorized report for current assignments, next follow-up dates and blockers.");
    text.push(lastSync);
    return text.join("\n");
  }
  const { submissions, candidates, pending, overdue, available } = result.totals;
  text.push(`Submissions: ${submissions} · Unique candidates: ${candidates ?? "unavailable"}`);
  text.push(`Current pending feedback: ${pending} · Over ${result.overdueHours} hours: ${overdue}`);
  if (recent !== undefined) text.push(`Status changes detected in the last two hours: ${recent}`);
  {
    const changes = result.changes.filter(item => /^[A-Z_]+$/.test(item.label));
    text.push(`Available within 15 days in this cohort: ${available ?? "unavailable"} · Data issues: ${result.issueCount}`);
    text.push(`Status changes detected: ${result.statusTransitions}${changes.length ? ` — ${changes.map(item => `${readable(item.label)} ${item.count}`).join(", ")}` : ""}`);
  }
  const summarize = (values: Report["recruiters"]) => values.slice(0, 5)
    .map(item => `${item.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${item.count}`).join(", ");
  if (result.recruiters.length) text.push(`Recruiters: ${summarize(result.recruiters)}`);
  if (result.clients.length) text.push(`Clients: ${summarize(result.clients)}`);
  text.push("The dashboard has the full recruiter, client and role breakdowns.");
  text.push(lastSync);
  return text.join("\n");
}

async function approvedGroup(db: PoolClient, id: number, audience: Audience) {
  // Narrow row lock on the target conversation (avoids locking unrelated chat traffic via LOCK TABLE).
  const group = await db.query("SELECT id FROM conversations WHERE id=$1 AND type='group' FOR UPDATE", [id]);
  if (!group.rowCount) return null;
  const guests = await db.query("SELECT 1 FROM chat_external_invites WHERE conversation_id=$1 AND revoked_at IS NULL AND expires_at>NOW()", [id]);
  if (guests.rowCount) return null;
  const members = (await db.query("SELECT user_id FROM conversation_members WHERE conversation_id=$1", [id])).rows;
  if (!members.length || members.length > 100) return null;
  let allWorkspaceWide = true;
  const membersWithAccess: AuthAccess[] = [];
  for (const member of members) {
    const access = await loadUserAccess(Number(member.user_id), undefined, db);
    if (!access || !access.permissions["chat.view"] || !canUseBot(access)) return null;
    allWorkspaceWide &&= canSeeAll(access);
    membersWithAccess.push(access);
  }
  return audience === "management" && !allWorkspaceWide ? null : { allWorkspaceWide, membersWithAccess };
}

type Target = { audience: Audience; conversation_id: string; approved_by: string; enabled: boolean };

async function previousBoard(db: Sql, conversationId: number, messageId: number) {
  const previous = await db.query(`SELECT d.board_context,asked.content AS original_question,asked.created_at AS asked_at FROM messages original
    JOIN recruitment_report_deliveries d ON d.conversation_id=original.conversation_id AND d.delivery_key LIKE 'mention:%'
    JOIN messages reply ON reply.id=d.message_id AND reply.deleted_at IS NULL
    LEFT JOIN recruitment_bot_mentions request ON d.delivery_key='mention:'||request.message_id
    LEFT JOIN messages asked ON asked.id=request.message_id AND asked.deleted_at IS NULL AND asked.edited_at IS NULL
    WHERE original.id=$1 AND original.conversation_id=$2 AND (
      original.parent_message_id=reply.id OR (reply.id<original.id AND reply.created_at>=original.created_at-INTERVAL '20 minutes'
        AND reply.parent_message_id IS NOT DISTINCT FROM original.parent_message_id))
    ORDER BY (original.parent_message_id=reply.id) DESC NULLS LAST,reply.id DESC LIMIT 6`, [messageId, conversationId]);
  for (const row of previous.rows) {
    const context = readBoardContext(row.board_context);
    if (context) return context;
    const legacy = row.original_question && directAtsQuestion(row.original_question);
    if (legacy) return { askedAt: new Date(row.asked_at).toISOString(), question: legacy };
  }
  return null;
}

async function previousCandidateTerm(db: Sql, conversationId: number, requester: number, messageId: number) {
  const previous = await db.query(`SELECT m.content,d.candidate_context,d.delivery_key FROM messages original JOIN messages m
    ON m.conversation_id=original.conversation_id AND m.id<original.id
    LEFT JOIN recruitment_report_deliveries d ON d.delivery_key='mention:'||m.id AND d.conversation_id=m.conversation_id
    WHERE original.id=$1 AND m.conversation_id=$2 AND m.sender_id=$3 AND m.deleted_at IS NULL AND NOT m.is_system
      AND m.created_at>=original.created_at-INTERVAL '15 minutes'
    ORDER BY m.id DESC LIMIT 6`, [messageId, conversationId, requester]);
  for (const row of previous.rows) {
    const term = row.candidate_context || candidateStatusTerm(row.content);
    if (term) return term;
    if (row.delivery_key) return null;
    if (!isCandidateFollowUp(row.content)) break;
  }
  return null;
}

async function loadGroupHistory(conversationId: number, requesterId: number): Promise<ConversationTurn[]> {
  try {
    const res = await query(
      `SELECT question, assistant_reply, entity_context
       FROM recruitment_chat_turns
       WHERE conversation_id=$1 AND user_id=$2 AND created_at>NOW()-INTERVAL '2 hours'
       ORDER BY id DESC LIMIT 6`,
      [conversationId, requesterId]
    );
    return (res.rows as ConversationTurn[]).reverse();
  } catch {
    return [];
  }
}

export async function createHourlyGroup(name: string, memberIds: number[], actor: AuthAccess) {
  const cleanName = name.trim().slice(0, 100) || "Aasthix AI Hourly Updates";
  const uniqueMembers = [...new Set([actor.user_id, ...memberIds.filter(n => Number.isSafeInteger(n) && n > 0)])];
  return transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(1236944)");
    const validUsers = await db.query("SELECT id FROM users WHERE id = ANY($1::bigint[]) AND is_active = TRUE", [uniqueMembers]);
    if (validUsers.rowCount !== uniqueMembers.length) {
      throw new Error("All selected members must be active ATS users.");
    }
    const created = await db.query(
      "INSERT INTO conversations(name, type, created_by) VALUES ($1, 'group', $2) RETURNING id, name",
      [cleanName, actor.user_id]
    );
    const conversationId = Number(created.rows[0].id);
    for (const userId of uniqueMembers) {
      await db.query(
        "INSERT INTO conversation_members(conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [conversationId, userId]
      );
    }
    const groupCheck = await approvedGroup(db, conversationId, "hourly");
    if (!groupCheck) {
      throw new Error("Every member must have chat and recruitment access.");
    }
    await db.query(
      `INSERT INTO recruitment_report_targets(audience, conversation_id, approved_by, enabled)
       VALUES ('hourly', $1, $2, TRUE)
       ON CONFLICT (audience) DO UPDATE SET
         conversation_id = EXCLUDED.conversation_id,
         approved_by = EXCLUDED.approved_by,
         enabled = TRUE,
         approved_at = NOW()`,
      [conversationId, actor.user_id]
    );
    await audit(db, actor.user_id, "target.hourly_group_created", { conversationId, name: cleanName, memberCount: uniqueMembers.length });
    return { conversationId, name: cleanName, allWorkspaceWide: groupCheck.allWorkspaceWide };
  });
}

export async function setTarget(audience: Audience, id: number, enabled: boolean, actor: AuthAccess) {
  await transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(1236944)");
    if (enabled && !await approvedGroup(db, id, audience)) {
      throw new Error("Choose a group where every member has the required recruitment access and guest access is off.");
    }
    await db.query(`INSERT INTO recruitment_report_targets(audience,conversation_id,approved_by,enabled)
      VALUES($1,$2,$3,$4) ON CONFLICT(audience) DO UPDATE SET
      conversation_id=EXCLUDED.conversation_id,approved_by=EXCLUDED.approved_by,enabled=EXCLUDED.enabled,approved_at=NOW()`,
    [audience, id, actor.user_id, enabled]);
    await audit(db, actor.user_id, "target.saved", { audience, id, enabled });
  });
}

type GroupQuestion = {
  messageId: number;
  requester: number;
  original: string;
  aiReply?: { text: string; sources: { label: string; href: string }[]; entityContext: Record<string, unknown> } | null;
  forceNoAccess?: boolean;
};

async function post(target: Target, key: string, content: string | GroupQuestion) {
  const conversationId = Number(target.conversation_id);
  const message = await transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(1236944)");
    const fresh = await db.query("SELECT * FROM recruitment_report_targets WHERE audience=$1 FOR UPDATE", [target.audience]);
    const current: Target | undefined = fresh.rows[0];
    if (!current?.enabled || Number(current.conversation_id) !== conversationId) return null;
    const group = await approvedGroup(db, conversationId, target.audience);
    if (!group) return null;
    const approver = await loadUserAccess(Number(current.approved_by), undefined, db);
    if (!approver || !canManage(approver)) return null;
    let reply = typeof content === "string" ? content : null;
    let candidateContext: string | null = null;
    let boardContext: BoardContext | null = null;
    let parentMessageId: number | null = null;
    let sources: { label: string; href: string }[] = [];
    let entityContext: Record<string, unknown> | null = null;
    let safeQuestion = "";

    if (typeof content !== "string") {
      const access = await loadUserAccess(content.requester, undefined, db);
      const checked = await db.query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [conversationId, content.requester]);
      if (!access?.permissions["chat.view"] || !canUseBot(access) || !checked.rowCount) return null;
      const original = (await db.query(`SELECT content,created_at,parent_message_id FROM messages WHERE id=$1 AND conversation_id=$2
        AND sender_id=$3 AND deleted_at IS NULL AND NOT is_system FOR SHARE`,
      [content.messageId, conversationId, content.requester])).rows[0];
      if (!original || original.content !== content.original) return null;
      parentMessageId = original.parent_message_id == null ? null : Number(original.parent_message_id);
      safeQuestion = original.content.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]").replace(/(?:\+?\d[ ()-]*){9,}/g, "[phone]").slice(0, 400);

      if (content.forceNoAccess) {
        reply = "Aasthix AI · Open the ATS board or Aasthix AI private chat with your own access. This group includes members without workspace-wide recruitment access.";
        sources = [{ label: "Open Aasthix AI", href: "/recruitment-intelligence" }];
      } else if (content.aiReply) {
        reply = content.aiReply.text;
        sources = content.aiReply.sources;
        entityContext = content.aiReply.entityContext;
        if (sources[0]) reply += `\nATS board: ${sources[0].href}`;
      } else {
        const previous = isRosterFollowUp(original.content)
          ? await previousBoard(db, conversationId, content.messageId) : null;
        const context = resolveBoardQuestion(original.content, null, previous, new Date(original.created_at));
        if (context) {
          const board = context.question;
          if (group.allWorkspaceWide && group.membersWithAccess.every(member => canReadAts(member, board)) && canReadAts(access, board)) {
            const date = new Date(context.askedAt);
            reply = board.kind === "ats" ? await atsAnswer(db, board, date) : await boardAnswer(db, board, date);
            boardContext = context;
            sources = [{ label: "Open source board", href: boardLink(board) }];
          } else {
            reply = "Aasthix AI · Open the ATS board with your own access. This group includes members without board access.";
          }
          reply += `\nATS board: ${boardLink(board)}`;
        } else if (isRosterFollowUp(original.content)) {
          reply = "Aasthix AI · Which list do you mean? Try “Who has interviews today?” or reply directly to the board count.";
        } else {
          const followUp = isCandidateFollowUp(original.content);
          let term = candidateStatusTerm(original.content);
          if (!term && followUp) term = await previousCandidateTerm(db, conversationId, content.requester, content.messageId);
          if (term) {
            if (group.allWorkspaceWide && canSeeAll(access)) {
              const result = await searchCandidate(access, term, { exactName: true, db });
              reply = candidateText(result);
              if (result.ats.length === 1) candidateContext = `ATS #${result.ats[0].id}`;
              else if (!result.ats.length && !result.stale) {
                const sheet = result.sheet.filter(row => !row.missing_since);
                if (sheet.length === 1) candidateContext = `Sheet #${sheet[0].source_no}`;
              }
            } else {
              reply = "Aasthix AI · Open Candidate lookup in Recruitment Intelligence to see the candidate records you have access to.";
              candidateContext = term;
            }
          }
        }
      }
    }

    if (!reply) return null;
    const claimed = await db.query(`INSERT INTO recruitment_report_deliveries(delivery_key,audience,conversation_id)
      VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING delivery_key`, [key, target.audience, conversationId]);
    if (!claimed.rowCount) return null;
    const inserted = await db.query(`INSERT INTO messages(conversation_id,sender_id,content,is_system,parent_message_id)
      SELECT $1,id,$2,TRUE,$4 FROM users WHERE email=$3 AND is_active=FALSE AND password_hash IS NULL
      RETURNING *`, [conversationId, reply, BOT_EMAIL, parentMessageId]);
    const saved = inserted.rows[0];
    if (!saved) throw new Error("Recruitment chat system identity is unavailable.");
    await db.query("UPDATE conversations SET updated_at=NOW() WHERE id=$1", [conversationId]);
    await db.query("UPDATE recruitment_report_deliveries SET message_id=$2,candidate_context=$3,board_context=$4 WHERE delivery_key=$1", [key, saved.id, candidateContext, boardContext]);
    if (typeof content !== "string" && safeQuestion) {
      try {
        await db.query(
          `INSERT INTO recruitment_chat_turns(user_id,conversation_id,question,report_kind,report_period,board_context,assistant_reply,sources,entity_context)
           VALUES($1,$2,$3,'chat','today',$4,$5,$6::jsonb,$7::jsonb)`,
          [content.requester, conversationId, safeQuestion, boardContext, reply, JSON.stringify(sources), entityContext ? JSON.stringify(entityContext) : null]
        );
      } catch {
        // Non-fatal if migration 0126 hasn't been applied in a legacy fixture.
      }
    }
    return { ...saved, sender_name: "Aasthix AI", sender_email: BOT_EMAIL, ...(boardContext ? { content: undefined, reload_message: true } : {}) };
  });
  if (message) publishChatEvent(message.parent_message_id ? "thread.reply" : "message.created", conversationId, message);
  return Boolean(message);
}

export function candidateText(result: Awaited<ReturnType<typeof searchCandidate>>, topic: CandidateTopic = "overview") {
  const title = "Aasthix AI · Candidate status";
  const clean = (value: string) => value.replace(/[\s@]+/g, " ").trim().slice(0, 180);
  const ats = result.ats[0];
  if (result.ats.length > 1) {
    return `${title}\nMultiple ATS records match this name. Use Candidate lookup to confirm the record, then ask for its ATS ID.`;
  }
  if (ats) {
    const applications = ats.applications as {
      id: number; stage: string; client: string; role: string; interview_datetime: string | null;
      interview_round_status: string | null; match: number | null; interview_history: { event_type: string; new_round_label: string | null }[];
    }[];
    const lines = applications.slice(0, 8).map(item => {
      const summary = [item.stage, item.role, item.client].filter(Boolean).map(clean).join(" · ");
      const interview = describeInterview(item.interview_datetime, item.interview_round_status);
      const detail = [summary];
      if (interview) detail.push(interview);
      else if (topic === "interview") detail.push("No interview date recorded");
      if (topic === "history" || topic === "interview") {
        for (const event of item.interview_history.slice(0, 3)) detail.push([readable(clean(event.event_type)), event.new_round_label && clean(event.new_round_label)].filter(Boolean).join(" "));
      }
      if (topic === "match") detail.push(item.match == null ? "No saved JD match score" : `Saved JD match ${item.match}%`);
      return detail.join(" · ");
    });
    if (applications.length > 8) lines.push("Open Candidate lookup for the remaining applications.");
    const ids = new Set(applications.map(item => Number(item.id)));
    const linked = result.sheet.filter(row => ids.has(Number(row.linked_application_id)) && !row.missing_since);
    if (!result.stale) lines.push(...linked.slice(0, 3).map(row => sheetStatus(row, topic)));
    if (!result.stale && result.sheet.some(row => !row.missing_since && !linked.includes(row))) {
      lines.push("Candidate lookup also has same-name Sheet records without a verified link to this application.");
    }
    if (["feedback", "next_step", "notice", "offer", "joining"].includes(topic) && (!linked.length || result.stale)) {
      lines.push(topic === "feedback" ? "See Candidate lookup for any authorized feedback notes." : "No current linked Sheet update for this application.");
    }
    return [`${title} · ${clean(ats.full_name)} (ATS #${ats.id})`, ...(lines.length ? lines : ["No ATS application stage is recorded."])].join("\n");
  }
  const sheet = result.sheet.filter(row => !row.missing_since);
  if (result.stale) return `${title}\nNo matching ATS record. The last synced Sheet data is unavailable or stale.`;
  if (sheet.length > 1) return `${title}\nMultiple Sheet submissions match. Use Candidate lookup or ask for a specific Sheet number.`;
  if (sheet.length === 1) {
    const row = sheet[0];
    return `${title} · ${clean(row.candidate)}\n${sheetStatus(row, topic)}`;
  }
  return `${title}\nNo exact match in the ATS or current Sheet data. Check the name or use Candidate lookup.`;
}

function sheetStatus(row: Awaited<ReturnType<typeof searchCandidate>>["sheet"][number], topic: CandidateTopic) {
  const safe = (value: string) => value.replace(/[\s@]+/g, " ").trim().slice(0, 180);
  const details = [`Synced Sheet #${safe(row.source_no)}`, readable(row.status), row.role, row.client].filter(Boolean).map(safe);
  if (topic === "notice") details.push(row.notice_days == null ? "Notice period unavailable" : `Recorded notice period ${row.notice_days} days`);
  if (topic === "next_step" && row.next_action) details.push(safe(row.next_action));
  if (topic === "feedback") details.push("See Candidate lookup for authorized feedback notes");
  if (topic === "history") {
    for (const change of (row.last_status ?? []).slice(0, 3)) details.push(`${readable(change.previous_status)} → ${readable(change.current_status)}`);
  }
  if (topic === "interview") details.push("Open Candidate lookup for interview details");
  return details.join(" · ");
}

export async function enqueueMention(
  conversationId: number,
  requester: AuthAccess,
  messageId: unknown,
  content: string,
  parentMessageId?: number | null
) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true" || !canUseBot(requester)) return false;

  const explicitMention = isBotMention(content);
  const board = directAtsQuestion(content);
  let replyToBot = false;
  if (!explicitMention && !board && parentMessageId) {
    const check = await query(
      `SELECT 1 FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.id = $1 AND m.conversation_id = $2 AND u.email = $3`,
      [parentMessageId, conversationId, BOT_EMAIL]
    );
    replyToBot = Boolean(check.rowCount);
  }

  // Strictly avoid queuing casual team chat (no implicit keyword/question-mark guessing).
  if (!explicitMention && !board && !replyToBot) return false;

  const request = interpret(stripBotMention(content));
  const saved = await query(
    `INSERT INTO recruitment_bot_mentions(message_id,conversation_id,requester_id,report_period,phase,phase_detail)
     SELECT $1,$2,$3,$4,'queued','Queued…'
     WHERE EXISTS (SELECT 1 FROM recruitment_report_targets WHERE conversation_id=$2 AND enabled)
     ON CONFLICT DO NOTHING RETURNING message_id`,
    [messageId, conversationId, requester.user_id, request.period]
  );
  if (saved.rowCount) {
    emitMentionStatus(conversationId, Number(messageId), requester.user_id, "queued", {
      phase: "queued",
      phase_detail: "Queued…",
      parent_message_id: parentMessageId ?? null,
    });
    return true;
  }
  return false;
}

export async function runRecruitmentSync(now = new Date()) {
  if (!botEnabled()) return { skipped: "Recruitment Intelligence is off." };
  const sync = await synchronize(null, now);
  await refreshAlerts();
  return sync;
}

export async function runRecruitmentDelivery(now = new Date(), includeQuestions = true) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true") return { delivered: 0 };
  const targets = (await query("SELECT * FROM recruitment_report_targets WHERE enabled", [])).rows as Target[];
  const coreTargets = targets.filter(t => (coreAudiences as readonly string[]).includes(t.audience));
  const hourlyTarget = targets.find(t => t.audience === "hourly");
  if (coreTargets.length < coreAudiences.length && !hourlyTarget) {
    return { delivered: includeQuestions ? (await runRecruitmentQuestions(now)).delivered : 0, waitingForGroupApproval: true };
  }
  const [slots, hourly] = await Promise.all([
    query("SELECT * FROM recruitment_report_schedule", []).then(r => r.rows as Slot[]),
    loadHourlySchedule(),
  ]);
  const reports = new Map<Period, Promise<Report>>();
  const getReport = (period: Period) => {
    if (!reports.has(period)) reports.set(period, report({ all: true, userId: null }, period, now));
    return reports.get(period)!;
  };
  let delivered = 0;

  if (hourly.enabled) {
    const slot = scheduledHourlySlot(hourly, now);
    if (slot) {
      const result = await getReport("today");
      if (result.totals && !result.stale) {
        const delta = slot.kind === "hourly" && slot.windowFrom && slot.windowTo
          ? await hourlyWindowDelta({ query }, slot.windowFrom, slot.windowTo, slot.label)
          : null;
        const shouldSkipQuiet =
          slot.kind === "hourly" &&
          hourly.skip_if_no_change &&
          delta !== null &&
          delta.newSubmissions === 0 &&
          delta.statusChanges === 0;
        if (!shouldSkipQuiet) {
          const atsDelta = hourly.include_ats_delta ? await atsDailyDelta({ query }, indiaTime(now).day) : null;
          // If a dedicated hourly group is enabled, send 9 AM - 9 PM updates ONLY there (keeps Management & Recruiting clean).
          const destinations = hourlyTarget ? [hourlyTarget] : coreTargets;
          for (const target of destinations) {
            if (target.audience === "recruiting" && slot.kind === "hourly" && !hourly.send_to_recruiting) continue;
            let allWorkspaceWide = target.audience === "management";
            if (target.audience !== "management") {
              const members = (await query("SELECT user_id FROM conversation_members WHERE conversation_id=$1", [Number(target.conversation_id)])).rows;
              allWorkspaceWide = members.length > 0;
              for (const m of members) {
                const access = await loadUserAccess(Number(m.user_id));
                if (!access || !canSeeAll(access)) {
                  allWorkspaceWide = false;
                  break;
                }
              }
            }
            const text = formatHourlyGroupText({
              result,
              audience: target.audience,
              slot,
              allMembersWorkspaceWide: allWorkspaceWide,
              delta,
              atsDelta,
            });
            if (await post(target, `schedule:${target.audience}:${target.conversation_id}:${slot.key}`, text)) delivered++;
          }
        }
      }
    }
    // Keep weekly & monthly summary slots active on Management / Recruiting (not the hourly group).
    for (const slot of scheduledSlots(slots, now)) {
      if (slot.slot !== "weekly" && slot.slot !== "monthly") continue;
      for (const target of coreTargets) {
        const result = await getReport(slot.period);
        if (!result.totals || result.stale) continue;
        if (await post(target, `schedule:${target.audience}:${target.conversation_id}:${slot.key}`, groupText(result, target.audience, slot.label))) delivered++;
      }
    }
  } else {
    for (const slot of scheduledSlots(slots, now)) {
      for (const target of coreTargets) {
        const result = await getReport(slot.period);
        if (!result.totals || result.stale) continue;
        let recent: number | undefined;
        if (target.audience === "management" && slot.slot.startsWith("pulse-")) {
          const counted = await query(`SELECT COUNT(*)::int AS count FROM recruitment_sheet_changes
            WHERE previous_status<>current_status AND detected_at>$1::timestamptz-INTERVAL '2 hours'
              AND detected_at<=$1::timestamptz`, [now]);
          recent = counted.rows[0].count;
        }
        if (await post(target, `schedule:${target.audience}:${target.conversation_id}:${slot.key}`, groupText(result, target.audience, slot.label, recent))) delivered++;
      }
    }
  }
  if (includeQuestions) delivered += (await runRecruitmentQuestions(now)).delivered;
  return { delivered };
}

export async function runRecruitmentQuestions(now = new Date(), conversationId?: number) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true") return { delivered: 0 };
  const targets = (await query("SELECT * FROM recruitment_report_targets WHERE enabled", [])).rows as Target[];
  await query(`UPDATE recruitment_bot_mentions r SET outcome='failed',finished_at=NOW(),phase='failed',error_detail='Question expired before processing.'
    WHERE r.finished_at IS NULL AND r.created_at<NOW()-INTERVAL '1 day'`, []);
  let delivered = 0;
  const mentions = await query(`SELECT r.*, m.content, m.parent_message_id FROM recruitment_bot_mentions r JOIN messages m ON m.id=r.message_id
    WHERE r.finished_at IS NULL AND r.created_at>NOW()-INTERVAL '1 day' AND m.deleted_at IS NULL
      AND ($1::bigint IS NULL OR r.conversation_id=$1) AND (r.started_at IS NULL OR r.started_at<NOW()-INTERVAL '2 minutes')
    ORDER BY r.created_at,m.id LIMIT 20`, [conversationId ?? null]);

  for (const mention of mentions.rows) {
    const convId = Number(mention.conversation_id);
    const msgId = Number(mention.message_id);
    const requester = Number(mention.requester_id);
    const parentId = mention.parent_message_id == null ? null : Number(mention.parent_message_id);

    const lease = await query(
      `UPDATE recruitment_bot_mentions
       SET started_at=NOW(), phase='understanding', phase_detail='Understanding question…', error_code=NULL, error_detail=NULL, updated_at=NOW()
       WHERE message_id=$1 AND finished_at IS NULL AND (started_at IS NULL OR started_at<NOW()-INTERVAL '2 minutes')
       RETURNING started_at::text`,
      [msgId]
    );
    if (!lease.rowCount) continue;

    emitMentionStatus(convId, msgId, requester, "working", {
      phase: "understanding",
      phase_detail: "Understanding question…",
      parent_message_id: parentId,
    });

    const updatePhase = async (phase: string, phaseDetail: string) => {
      try {
        await query(
          `UPDATE recruitment_bot_mentions SET phase=$2, phase_detail=$3, updated_at=NOW() WHERE message_id=$1 AND finished_at IS NULL`,
          [msgId, phase, phaseDetail]
        );
      } catch {
        // Non-fatal
      }
      emitMentionStatus(convId, msgId, requester, "working", {
        phase,
        phase_detail: phaseDetail,
        parent_message_id: parentId,
      });
    };

    let outcome: "answered" | "unanswered" | "failed" | "ignored" = "ignored";
    let errorCode: string | null = null;
    let errorDetail: string | null = null;

    try {
      const answered = await query("SELECT 1 FROM recruitment_report_deliveries WHERE delivery_key=$1", [`mention:${msgId}`]);
      if (answered.rowCount) {
        outcome = "answered";
      } else {
        const target = targets.find(row => Number(row.conversation_id) === convId);
        if (target) {
          const direct = directAtsQuestion(mention.content);
          const rosterFollowUp = isRosterFollowUp(mention.content);
          let aiReply: GroupQuestion["aiReply"] = null;
          let forceNoAccess = false;

          if (!direct && !rosterFollowUp && aiAgentEnabled()) {
            const access = await loadUserAccess(requester);
            const members = (await query("SELECT user_id FROM conversation_members WHERE conversation_id=$1", [convId])).rows;
            let allHaveWorkspaceScope = Boolean(access && canSeeAll(access));
            for (const m of members) {
              const memberAccess = Number(m.user_id) === requester ? access : await loadUserAccess(Number(m.user_id));
              if (!memberAccess || !canSeeAll(memberAccess)) {
                allHaveWorkspaceScope = false;
                break;
              }
            }
            if (!access?.permissions["chat.view"] || !canUseBot(access)) {
              outcome = "ignored";
            } else if (!allHaveWorkspaceScope) {
              forceNoAccess = true;
            } else {
              const history = await loadGroupHistory(convId, requester);
              const result = await runRecruitmentAgent({
                question: mention.content,
                history,
                context: { db: { query }, access, surface: "group", askedAt: now },
                onPhase: updatePhase,
              });
              if (result.ok) {
                aiReply = { text: result.reply, sources: result.sources, entityContext: result.entityContext };
              } else {
                outcome = "failed";
                errorCode = result.errorCode;
                errorDetail = result.message;
              }
            }
          }

          if (outcome !== "failed") {
            const posted = await post(target, `mention:${msgId}`, {
              messageId: msgId,
              requester,
              original: mention.content,
              aiReply,
              forceNoAccess,
            });
            if (posted) {
              delivered++;
              outcome = "answered";
            } else {
              outcome = "unanswered";
              errorDetail = "I couldn’t match this request to a supported record. Try naming a board, candidate, job, or date.";
            }
          }
        }
      }
    } catch (error) {
      console.error("Recruitment Chat question failed", error instanceof Error ? error.name : "Unknown error");
      outcome = "failed";
      errorCode = "exception";
      errorDetail = "Aasthix AI hit an unexpected error while checking records. Please retry.";
    } finally {
      await query(
        `UPDATE recruitment_bot_mentions
         SET finished_at=NOW(), outcome=$2, phase=$2, phase_detail=NULL, error_code=$4, error_detail=$5, updated_at=NOW()
         WHERE message_id=$1 AND started_at=$3`,
        [msgId, outcome, lease.rows[0].started_at, errorCode, errorDetail]
      );
      emitMentionStatus(convId, msgId, requester, outcome === "ignored" ? null : outcome, {
        phase: outcome,
        phase_detail: null,
        error_detail: errorDetail,
        parent_message_id: parentId,
      });
    }
  }
  return { delivered };
}

/**
 * Non-blocking fast-path fallback so @Aasthix AI answers promptly even when Redis or the
 * standalone recruitment-worker service isn't running. Set RECRUITMENT_INLINE_FALLBACK=false
 * to force worker-only processing.
 */
export function maybeRunInlineQuestion(conversationId: number) {
  if (process.env.RECRUITMENT_INLINE_FALLBACK === "false") return;
  const delayMs = process.env.REDIS_URL?.trim() && process.env.RECRUITMENT_INLINE_FALLBACK !== "true" ? 2_500 : 25;
  const timer = setTimeout(() => {
    void runRecruitmentQuestions(new Date(), conversationId).catch((error) => {
      console.warn("Inline recruitment question run failed", error instanceof Error ? error.message : "unknown");
    });
  }, delayMs);
  if (typeof timer.unref === "function") timer.unref();
}

export async function runRecruitmentTick(now = new Date()) {
  const sync = await runRecruitmentSync(now);
  return { sync, ...await runRecruitmentDelivery(now) };
}

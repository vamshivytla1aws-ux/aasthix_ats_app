import type { PoolClient } from "pg";
import { query } from "../db";
import { publishChatEvent } from "../chat/realtimeBus";
import { loadUserAccess, type AuthAccess } from "../rbac";
import { refreshAlerts } from "./alerts";
import { boardAnswer, isRosterFollowUp } from "./board";
import { atsAnswer, boardLink, canReadAts } from "./atsRead";
import { directAtsQuestion, readBoardContext, resolveBoardQuestion, type BoardContext } from "./atsQuestion";
import { chatAiEnabled, interpretCandidateQuestion, mayBeCandidateQuestion, type CandidateTopic } from "./chatAi";
import { indiaTime, offsetDay } from "./domain";
import { candidateStatusTerm, describeInterview, isBotMention, isCandidateFollowUp, stripBotMention } from "./question";
import { canManage, canSeeAll, canUseBot, interpret, readable, report, searchCandidate, type Period, type Report } from "./report";
import { audit, botEnabled, synchronize, transaction, type Sql } from "./sync";

export const BOT_EMAIL = "recruitment-bot@aasthix.invalid";
export const audiences = ["management", "recruiting"] as const;
export type Audience = typeof audiences[number];
export const slotKeys = ["morning", "pulse-1", "pulse-2", "pulse-3", "pulse-4", "eod", "weekly", "monthly"] as const;
type SlotKey = typeof slotKeys[number];
type Slot = { slot_key: SlotKey; local_time: string; enabled: boolean };

export const slotTitle: Record<SlotKey, string> = {
  morning: "Morning follow-ups", "pulse-1": "Recruitment update", "pulse-2": "Recruitment update",
  "pulse-3": "Recruitment update", "pulse-4": "Recruitment update", eod: "End-of-day recruitment report",
  weekly: "Weekly recruitment report", monthly: "Monthly recruitment report",
};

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
  // External guests have a separate message API and must never be a bot audience.
  await db.query("LOCK TABLE chat_external_invites, conversation_members, users, user_permissions IN SHARE MODE");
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
    ORDER BY (original.parent_message_id=reply.id) DESC NULLS LAST,reply.id DESC LIMIT 6`,[messageId,conversationId]);
  for (const row of previous.rows) {
    const context = readBoardContext(row.board_context);
    if (context) return context;
    const legacy = row.original_question && directAtsQuestion(row.original_question);
    if (legacy) return {askedAt:new Date(row.asked_at).toISOString(),question:legacy};
  }
  return null;
}

async function previousCandidateTerm(db: Sql, conversationId: number, requester: number, messageId: number, useAi = false) {
  const previous = await db.query(`SELECT m.content,d.candidate_context,d.delivery_key FROM messages original JOIN messages m
    ON m.conversation_id=original.conversation_id AND m.id<original.id
    LEFT JOIN recruitment_report_deliveries d ON d.delivery_key='mention:'||m.id AND d.conversation_id=m.conversation_id
    WHERE original.id=$1 AND m.conversation_id=$2 AND m.sender_id=$3 AND m.deleted_at IS NULL AND NOT m.is_system
      AND m.created_at>=original.created_at-INTERVAL '15 minutes'
    ORDER BY m.id DESC LIMIT 6`, [messageId, conversationId, requester]);
  for (const row of previous.rows) {
    const term = useAi && row.delivery_key ? row.candidate_context : candidateStatusTerm(row.content);
    if (term) return term;
    if (useAi && row.delivery_key) return null;
    if (!useAi && !isCandidateFollowUp(row.content)) break;
  }
  return null;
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

type GroupQuestion = { messageId: number; requester: number; original: string; summary: string | null;
  intent: Awaited<ReturnType<typeof interpretCandidateQuestion>>; previous: string | null };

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
    if (typeof content !== "string") {
      const access = await loadUserAccess(content.requester, undefined, db);
      const checked = await db.query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [conversationId, content.requester]);
      if (!access?.permissions["chat.view"] || !canUseBot(access) || !checked.rowCount) return null;
      const original = (await db.query(`SELECT content,created_at,parent_message_id FROM messages WHERE id=$1 AND conversation_id=$2
        AND sender_id=$3 AND deleted_at IS NULL AND NOT is_system FOR SHARE`,
      [content.messageId, conversationId, content.requester])).rows[0];
      if (!original || original.content !== content.original) return null;
      parentMessageId = original.parent_message_id == null ? null : Number(original.parent_message_id);
      const previous = isRosterFollowUp(original.content) || content.intent?.action === "previous_board"
        ? await previousBoard(db, conversationId, content.messageId) : null;
      const context = resolveBoardQuestion(original.content, content.intent, previous, new Date(original.created_at));
      if (context) {
        const board = context.question;
        if (group.allWorkspaceWide && group.membersWithAccess.every(member => canReadAts(member, board)) && canReadAts(access, board)) {
          const date = new Date(context.askedAt);
          reply = board.kind === "ats" ? await atsAnswer(db,board,date) : await boardAnswer(db,board,date);
          boardContext = context;
        } else {
          reply = "Aasthix AI · Open the ATS board with your own access. This group includes members without board access.";
        }
        reply += `\nATS board: ${boardLink(board)}`;
      } else if (isRosterFollowUp(original.content) || content.intent?.action === "previous_board") {
        reply = "Aasthix AI · Which list do you mean? Try “Who has interviews today?” or reply to the board count.";
      } else if (content.intent?.action === "ats") {
        reply = "Aasthix AI · I couldn’t verify those filters. Try a current pipeline count, an open jobs list, or interviews for a specific day.";
      } else {
        const followUp = isCandidateFollowUp(original.content);
        const intent = content.intent;
        let term = candidateStatusTerm(original.content);
        if (!intent && !term && followUp) term = await previousCandidateTerm(db, conversationId, content.requester, content.messageId);
        if (intent?.action === "candidate") term = intent.term;
        if (intent?.action === "previous") {
          const previous = await previousCandidateTerm(db, conversationId, content.requester, content.messageId, true);
          term = previous === content.previous ? previous : null;
        }
        if (intent?.action === "clarify" || intent?.action === "unsupported") term = null;
        if (term) {
          if (group.allWorkspaceWide && canSeeAll(access)) {
            let result = await searchCandidate(access, term, { exactName: true, db });
            if (intent?.action === "candidate" && !result.ats.length && !result.sheet.some(row => !row.missing_since) && !/^(?:ATS|Sheet)\b/i.test(term)) {
              result = await searchCandidate(access, term, { db });
              const sheet = result.sheet.filter(row => !row.missing_since);
              // A partial name can refer to different people across the two sources.
              if (result.ats.length + sheet.length > 1) {
                reply = "Aasthix AI · Several records match. Please give the full candidate name or an ATS or Sheet ID.";
              }
            }
            if (!reply) {
              reply = candidateText(result, intent?.topic);
              if (result.ats.length === 1) candidateContext = `ATS #${result.ats[0].id}`;
              else if (!result.ats.length && !result.stale) {
                const sheet = result.sheet.filter(row => !row.missing_since);
                if (sheet.length === 1) candidateContext = `Sheet #${sheet[0].source_no}`;
              }
            }
          } else {
            reply = "Aasthix AI · Open Candidate lookup in Recruitment Intelligence to see the candidate records you have access to.";
            candidateContext = term;
          }
        } else if (intent?.action === "unsupported") {
          reply = "Aasthix AI · I can check recorded stages, interviews, status history, offer and joining updates, and other recruitment facts. Use the authorized candidate profile for private details or edits.";
        } else if (intent?.action === "clarify" || intent?.action === "previous" || (!intent && followUp)) {
          reply = "Aasthix AI · Which candidate do you mean? Ask “What is the status of [full name]?” or include an ATS ID.";
        } else if (isBotMention(original.content)) {
          reply = content.summary || "Aasthix AI · Try asking for an interview roster, an open job list, a pipeline stage count, or an individual candidate by name.";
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
    return { ...saved, sender_name: "Aasthix AI", sender_email: BOT_EMAIL, ...(boardContext ? { content: undefined, reload_message: true } : {}) };
  });
  if (message) publishChatEvent(message.parent_message_id ? "thread.reply" : "message.created", conversationId, message);
  return Boolean(message);
}

export function candidateText(result: Awaited<ReturnType<typeof searchCandidate>>, topic: CandidateTopic = "overview") {
  const title = "Aasthix AI · Candidate status";
  const clean = (value: string) => value.replace(/[\s@]+/g, " ").trim().slice(0, 110);
  const ats = result.ats[0];
  if (result.ats.length > 1) {
    return `${title}\nMultiple ATS records match this name. Use Candidate lookup to confirm the record, then ask for its ATS ID.`;
  }
  if (ats) {
    const applications = ats.applications as { id: number; stage: string; client: string; role: string; interview_datetime: string | null;
      interview_round_status: string | null; match: number | null; interview_history: { event_type: string; new_round_label: string | null }[] }[];
    const lines = applications.slice(0, 5).map(item => {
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
    if (applications.length > 5) lines.push("Open Candidate lookup for the remaining applications.");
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
  const safe = (value: string) => value.replace(/[\s@]+/g, " ").trim().slice(0, 110);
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

export async function enqueueMention(conversationId: number, requester: AuthAccess, messageId: unknown, content: string) {
  const aiQuestion = chatAiEnabled() && mayBeCandidateQuestion(content);
  const board = directAtsQuestion(content) || isRosterFollowUp(content);
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true" ||
      !canUseBot(requester) || (!board && !aiQuestion && !isBotMention(content) && !candidateStatusTerm(content) && !isCandidateFollowUp(content))) return;
  if (!board && !aiQuestion && !isBotMention(content) && !candidateStatusTerm(content)) {
    const target = await query("SELECT 1 FROM recruitment_report_targets WHERE conversation_id=$1 AND enabled", [conversationId]);
    if (!target.rowCount || !await previousCandidateTerm({ query }, conversationId, requester.user_id, Number(messageId))) return;
  }
  const request = interpret(stripBotMention(content));
  const saved = await query(`INSERT INTO recruitment_bot_mentions(message_id,conversation_id,requester_id,report_period)
    SELECT $1,$2,$3,$4 WHERE EXISTS (SELECT 1 FROM recruitment_report_targets WHERE conversation_id=$2 AND enabled)
    ON CONFLICT DO NOTHING RETURNING message_id`, [messageId, conversationId, requester.user_id, request.period]);
  return Boolean(saved.rowCount);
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
  if (targets.length < audiences.length) return { delivered: includeQuestions ? (await runRecruitmentQuestions(now)).delivered : 0, waitingForGroupApproval: true };
  const slots = (await query("SELECT * FROM recruitment_report_schedule", [])).rows as Slot[];
  const reports = new Map<Period, Promise<Report>>();
  const getReport = (period: Period) => {
    if (!reports.has(period)) reports.set(period, report({ all: true, userId: null }, period, now));
    return reports.get(period)!;
  };
  let delivered = 0;
  for (const slot of scheduledSlots(slots, now)) {
    for (const target of targets) {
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
  if (includeQuestions) delivered += (await runRecruitmentQuestions(now)).delivered;
  return { delivered };
}

export async function runRecruitmentQuestions(now = new Date(), conversationId?: number) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true") return { delivered: 0 };
  const targets = (await query("SELECT * FROM recruitment_report_targets WHERE enabled", [])).rows as Target[];
  await query(`UPDATE recruitment_bot_mentions r SET outcome='failed',finished_at=NOW()
    WHERE r.finished_at IS NULL AND r.created_at<NOW()-INTERVAL '1 day'`,[]);
  let delivered = 0;
  const mentions = await query(`SELECT r.*, m.content FROM recruitment_bot_mentions r JOIN messages m ON m.id=r.message_id
    WHERE r.finished_at IS NULL AND r.created_at>NOW()-INTERVAL '1 day' AND m.deleted_at IS NULL
      AND ($1::bigint IS NULL OR r.conversation_id=$1) AND (r.started_at IS NULL OR r.started_at<NOW()-INTERVAL '2 minutes')
    ORDER BY r.created_at,m.id LIMIT 20`, [conversationId ?? null]);
  for (const mention of mentions.rows) {
    const lease = await query(`UPDATE recruitment_bot_mentions SET started_at=NOW() WHERE message_id=$1 AND finished_at IS NULL
      AND (started_at IS NULL OR started_at<NOW()-INTERVAL '2 minutes') RETURNING started_at::text`,[mention.message_id]);
    if (!lease.rowCount) continue;
    let outcome = "ignored";
    try {
      const answered = await query("SELECT 1 FROM recruitment_report_deliveries WHERE delivery_key=$1",[`mention:${mention.message_id}`]);
      if (answered.rowCount) {
        outcome = "answered";
      } else {
        const target = targets.find(row => Number(row.conversation_id) === Number(mention.conversation_id));
        if (target) {
          const requester = Number(mention.requester_id);
          const messageId = Number(mention.message_id);
          let previous: string | null = null;
          let intent: GroupQuestion["intent"] = null;
          const board = directAtsQuestion(mention.content);
          if (!board && !isRosterFollowUp(mention.content) && chatAiEnabled() && mayBeCandidateQuestion(mention.content)) {
            const access = await loadUserAccess(requester);
            const member = await query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [target.conversation_id, requester]);
            if (access?.permissions["chat.view"] && canUseBot(access) && member.rowCount) {
              previous = await previousCandidateTerm({ query }, Number(target.conversation_id), requester, messageId, true);
              const priorBoard = await previousBoard({query},Number(target.conversation_id),messageId);
              intent = await interpretCandidateQuestion(mention.content, Boolean(previous), Boolean(priorBoard));
            }
          }
          const summary = !board && isBotMention(mention.content) && !candidateStatusTerm(mention.content) && !isCandidateFollowUp(mention.content)
            && (!intent || intent.action === "ignore")
            ? groupText(await report({all:true,userId:null},mention.report_period,now), target.audience, "Recruitment summary") : null;
          if (await post(target, `mention:${mention.message_id}`, {
            messageId, requester, original: mention.content, summary, intent, previous,
          })) {
            delivered++;
            outcome = "answered";
          } else if (isBotMention(mention.content) || /\b(?:ATS|candidate|interviews?|pipeline|jobs?|requisitions?|recruiters?|screening|offers?|joining)\b/i.test(mention.content)) {
            outcome = "unanswered";
          }
        }
      }
    } catch (error) {
      console.error("Recruitment Chat question failed", error instanceof Error ? error.name : "Unknown error");
      outcome = "failed";
    } finally {
      await query("UPDATE recruitment_bot_mentions SET finished_at=NOW(),outcome=$2 WHERE message_id=$1 AND started_at=$3", [mention.message_id,outcome,lease.rows[0].started_at]);
    }
  }
  return { delivered };
}

export async function runRecruitmentTick(now = new Date()) {
  const sync = await runRecruitmentSync(now);
  return { sync, ...await runRecruitmentDelivery(now) };
}

import type { PoolClient } from "pg";
import { query } from "../db";
import { publishChatEvent } from "../chat/realtimeBus";
import { loadUserAccess, type AuthAccess } from "../rbac";
import { refreshAlerts } from "./alerts";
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
  for (const member of members) {
    const access = await loadUserAccess(Number(member.user_id), undefined, db);
    if (!access || !access.permissions["chat.view"] || !canUseBot(access)) return null;
    allWorkspaceWide &&= canSeeAll(access);
  }
  return audience === "management" && !allWorkspaceWide ? null : { allWorkspaceWide };
}

type Target = { audience: Audience; conversation_id: string; approved_by: string; enabled: boolean };

async function previousCandidateTerm(db: Sql, conversationId: number, requester: number, messageId: number) {
  const previous = await db.query(`SELECT m.content FROM messages original JOIN messages m
    ON m.conversation_id=original.conversation_id AND m.id<original.id
    WHERE original.id=$1 AND m.conversation_id=$2 AND m.sender_id=$3 AND m.deleted_at IS NULL AND NOT m.is_system
      AND m.created_at>=original.created_at-INTERVAL '15 minutes'
    ORDER BY m.id DESC LIMIT 6`, [messageId, conversationId, requester]);
  for (const row of previous.rows) {
    const term = candidateStatusTerm(row.content);
    if (term) return term;
    if (!isCandidateFollowUp(row.content)) break;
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

async function post(target: Target, key: string, content: string | { messageId: number; requester: number; original: string; summary: string | null }) {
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
    if (typeof content !== "string") {
      const access = await loadUserAccess(content.requester, undefined, db);
      const checked = await db.query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [conversationId, content.requester]);
      if (!access?.permissions["chat.view"] || !canUseBot(access) || !checked.rowCount) return null;
      const original = (await db.query(`SELECT content FROM messages WHERE id=$1 AND conversation_id=$2
        AND sender_id=$3 AND deleted_at IS NULL AND NOT is_system FOR SHARE`,
      [content.messageId, conversationId, content.requester])).rows[0];
      if (!original || original.content !== content.original) return null;
      const followUp = isCandidateFollowUp(original.content);
      const term = candidateStatusTerm(original.content) ?? (followUp
        ? await previousCandidateTerm(db, conversationId, content.requester, content.messageId) : null);
      if (term) {
        reply = group.allWorkspaceWide && canSeeAll(access)
          ? candidateText(await searchCandidate(access, term, { exactName: true, db }))
          : "Aasthix AI · Open Candidate lookup in Recruitment Intelligence to see the candidate records you have access to.";
      } else if (followUp) {
        reply = "Aasthix AI · Which candidate do you mean? Ask “What is the status of [full name]?” or include an ATS ID.";
      } else if (isBotMention(original.content)) {
        reply = content.summary;
      }
    }
    if (!reply) return null;
    const claimed = await db.query(`INSERT INTO recruitment_report_deliveries(delivery_key,audience,conversation_id)
      VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING delivery_key`, [key, target.audience, conversationId]);
    if (!claimed.rowCount) return null;
    const inserted = await db.query(`INSERT INTO messages(conversation_id,sender_id,content,is_system)
      SELECT $1,id,$2,TRUE FROM users WHERE email=$3 AND is_active=FALSE AND password_hash IS NULL
      RETURNING *`, [conversationId, reply, BOT_EMAIL]);
    const saved = inserted.rows[0];
    if (!saved) throw new Error("Recruitment chat system identity is unavailable.");
    await db.query("UPDATE conversations SET updated_at=NOW() WHERE id=$1", [conversationId]);
    await db.query("UPDATE recruitment_report_deliveries SET message_id=$2 WHERE delivery_key=$1", [key, saved.id]);
    return { ...saved, sender_name: "Aasthix AI", sender_email: BOT_EMAIL };
  });
  if (message) publishChatEvent("message.created", conversationId, message);
  return Boolean(message);
}

export function candidateText(result: Awaited<ReturnType<typeof searchCandidate>>) {
  const title = "Aasthix AI · Candidate status";
  const clean = (value: string) => value.replace(/[\s@]+/g, " ").trim().slice(0, 110);
  const ats = result.ats[0];
  if (result.ats.length > 1) {
    return `${title}\nMultiple ATS records match this name. Use Candidate lookup to confirm the record, then ask for its ATS ID.`;
  }
  if (ats) {
    const applications = ats.applications as { stage: string; client: string; role: string; interview_datetime: string | null; interview_round_status: string | null }[];
    const lines = applications.slice(0, 5).map(item => {
      const summary = [item.stage, item.role, item.client].filter(Boolean).map(clean).join(" · ");
      const interview = describeInterview(item.interview_datetime, item.interview_round_status);
      return interview ? `${summary} · ${interview}` : summary;
    });
    if (applications.length > 5) lines.push("Open Candidate lookup for the remaining applications.");
    return [`${title} · ${clean(ats.full_name)} (ATS #${ats.id})`, ...(lines.length ? lines : ["No ATS application stage is recorded."])].join("\n");
  }
  const sheet = result.sheet.filter(row => !row.missing_since);
  if (result.stale) return `${title}\nNo matching ATS record. The last synced Sheet data is unavailable or stale.`;
  if (sheet.length > 1) return `${title}\nMultiple Sheet submissions match. Use Candidate lookup or ask for a specific Sheet number.`;
  if (sheet.length === 1) {
    const row = sheet[0];
    return `${title} · ${clean(row.candidate)} (synced Sheet #${clean(row.source_no)})\n${[readable(row.status), row.role, row.client].filter(Boolean).map(clean).join(" · ")}`;
  }
  return `${title}\nNo exact match in the ATS or current Sheet data. Check the name or use Candidate lookup.`;
}

export async function enqueueMention(conversationId: number, requester: AuthAccess, messageId: unknown, content: string) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true" ||
      !canUseBot(requester) || (!isBotMention(content) && !candidateStatusTerm(content) && !isCandidateFollowUp(content))) return;
  if (!isBotMention(content) && !candidateStatusTerm(content)) {
    const target = await query("SELECT 1 FROM recruitment_report_targets WHERE conversation_id=$1 AND enabled", [conversationId]);
    if (!target.rowCount || !await previousCandidateTerm({ query }, conversationId, requester.user_id, Number(messageId))) return;
  }
  const request = interpret(stripBotMention(content));
  await query(`INSERT INTO recruitment_bot_mentions(message_id,conversation_id,requester_id,report_period)
    SELECT $1,$2,$3,$4 WHERE EXISTS (SELECT 1 FROM recruitment_report_targets WHERE conversation_id=$2 AND enabled)
    ON CONFLICT DO NOTHING`, [messageId, conversationId, requester.user_id, request.period]);
}

export async function runRecruitmentSync(now = new Date()) {
  if (!botEnabled()) return { skipped: "Recruitment Intelligence is off." };
  const sync = await synchronize(null, now);
  await refreshAlerts();
  return sync;
}

export async function runRecruitmentDelivery(now = new Date()) {
  if (!botEnabled() || process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED !== "true") return { delivered: 0 };
  const targets = (await query("SELECT * FROM recruitment_report_targets WHERE enabled", [])).rows as Target[];
  if (targets.length < audiences.length) return { delivered: 0, waitingForGroupApproval: true };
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
  const mentions = await query(`SELECT r.*, m.content FROM recruitment_bot_mentions r JOIN messages m ON m.id=r.message_id
    WHERE r.finished_at IS NULL AND r.created_at>NOW()-INTERVAL '1 day' AND m.deleted_at IS NULL
    ORDER BY r.created_at LIMIT 20`, []);
  for (const mention of mentions.rows) {
    const target = targets.find(row => Number(row.conversation_id) === Number(mention.conversation_id));
    if (target) {
      const summary = isBotMention(mention.content) && !candidateStatusTerm(mention.content) && !isCandidateFollowUp(mention.content)
        ? groupText(await getReport(mention.report_period), target.audience, "Recruitment summary") : null;
      if (await post(target, `mention:${mention.message_id}`, {
        messageId: Number(mention.message_id), requester: Number(mention.requester_id), original: mention.content, summary,
      })) delivered++;
    }
    await query("UPDATE recruitment_bot_mentions SET finished_at=NOW() WHERE message_id=$1", [mention.message_id]);
  }
  return { delivered };
}

export async function runRecruitmentTick(now = new Date()) {
  const sync = await runRecruitmentSync(now);
  return { sync, ...await runRecruitmentDelivery(now) };
}

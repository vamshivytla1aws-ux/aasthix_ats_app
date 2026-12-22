import { NextResponse } from "next/server";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { getAiModelConfig } from "@/lib/ai/modelConfig";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { acknowledgeAlert, listAlerts, refreshAlerts } from "@/lib/recruitmentIntelligence/alerts";
import { aiAgentEnabled, runRecruitmentAgent, type ConversationTurn } from "@/lib/recruitmentIntelligence/aiAgent";
import { audiences, createHourlyGroup, groupText, setTarget, slotKeys, slotTitle } from "@/lib/recruitmentIntelligence/delivery";
import { atsDailyDelta, formatHourlyGroupText, hourlyScheduleSchema, hourlyWindowDelta, loadHourlySchedule, nextHourlyRunLabel } from "@/lib/recruitmentIntelligence/hourlySchedule";
import { indiaTime, statuses, validDay } from "@/lib/recruitmentIntelligence/domain";
import { canManage, canSeeAll, canUseBot, freshness, interpret, kinds, periods, report, searchCandidate, viewFor, type Kind, type Period, type Report, type ReportFilters } from "@/lib/recruitmentIntelligence/report";
import { candidateStatusTerm, stripBotMention } from "@/lib/recruitmentIntelligence/question";
import { boardAnswer, isRosterFollowUp } from "@/lib/recruitmentIntelligence/board";
import { atsAnswer, boardLink, canReadAts } from "@/lib/recruitmentIntelligence/atsRead";
import { directAtsQuestion, readBoardContext, resolveBoardQuestion } from "@/lib/recruitmentIntelligence/atsQuestion";
import { sourceSchema } from "@/lib/recruitmentIntelligence/sheet";
import { audit, botEnabled, linkApplication, previewSource, readSource, reviewFeedback, saveSource, synchronize, transaction } from "@/lib/recruitmentIntelligence/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: noCache });
const id = z.number().int().positive().safe();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), source: sourceSchema }),
  z.object({ action: z.literal("save_source"), source: sourceSchema }),
  z.object({ action: z.literal("sync") }),
  z.object({ action: z.literal("ack_alert"), key: z.string().max(100) }),
  z.object({ action: z.literal("threshold"), hours: z.number().int().min(1).max(720) }),
  z.object({ action: z.literal("candidate"), term: z.string().trim().min(2).max(150) }),
  z.object({ action: z.literal("question"), question: z.string().trim().min(2).max(600) }),
  z.object({ action: z.literal("review"), id, status: z.enum(statuses) }),
  z.object({ action: z.literal("link"), submissionId: id, applicationId: id.nullable() }),
  z.object({ action: z.literal("acknowledge"), issue: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.literal("target"), audience: z.enum(audiences), conversationId: id, enabled: z.boolean(), approved: z.boolean().optional() }),
  z.object({ action: z.literal("preview_target"), audience: z.enum(audiences), slot: z.enum(slotKeys).default("eod") }),
  z.object({ action: z.literal("schedule"), slot: z.enum(slotKeys), localTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/), enabled: z.boolean() }),
  z.object({ action: z.literal("hourly_schedule"), schedule: hourlyScheduleSchema }),
  z.object({ action: z.literal("create_hourly_group"), name: z.string().trim().min(2).max(100).default("Aasthix AI Hourly Updates"), memberIds: z.array(id).max(100).default([]) }),
  z.object({ action: z.literal("preview_hourly"), audience: z.enum(audiences).default("hourly"), includeAtsDelta: z.boolean().default(false) }),
]);

function reportRows(result: Report) {
  const rows: (string | number)[][] = [["Section", "Metric", "Value"]];
  rows.push(["Period (IST)", "From", result.bounds.from], ["Period (IST)", "To", result.bounds.to],
    ["Source", "Last successful sync", result.lastSuccessAt ? new Date(result.lastSuccessAt).toISOString() : "Unavailable"],
    ["Source", "Freshness", result.stale ? "Stale or unavailable" : "Current"]);
  if (result.totals) {
    rows.push(["Totals", "Submissions", result.totals.submissions], ["Totals", "Unique candidates", result.totals.candidates ?? "Unavailable"],
      ["Totals", "Pending feedback", result.totals.pending], ["Totals", `Overdue ${result.overdueHours} hours`, result.totals.overdue],
      ["Totals", "Available within 15 days", result.totals.available ?? "Unavailable"],
      ["Totals", "Data quality issues", result.issueCount ?? "Unavailable"],
      ["Detected changes", "Status transitions", result.statusTransitions ?? "Unavailable"]);
  }
  for (const [section, values] of Object.entries({ Recruiter: result.recruiters, Client: result.clients,
    Role: result.roles, "Current pipeline": result.pipeline, "Status changes detected": result.changes })) {
    for (const item of values) rows.push([section, item.label, item.count]);
  }
  return rows;
}

async function download(result: Report, format: string) {
  const rows = reportRows(result);
  const filename = `recruitment-${result.bounds.from}-${result.bounds.to}`;
  if (format === "csv") {
    const quote = (cell: string | number) => {
      const text = String(cell);
      return '"' + (/^[\s\uFEFF]*[=+@\-]/.test(text) ? "'" : "") + text.replace(/"/g, '""') + '"';
    };
    return new Response("\uFEFF" + rows.map(row => row.map(quote).join(",")).join("\r\n"), {
      headers: { ...noCache, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}.csv"` },
    });
  }
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([595, 842]);
  let y = 780;
  const pdfLine = (line: string) => line.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "?");
  const header = () => page.drawText("Aasthix AI | Recruitment report", { x: 40, y: 805, size: 15, font: bold });
  header();
  for (const row of rows.slice(1)) {
    const pieces = pdfLine(row.join("   |   ")).match(/.{1,86}/g) ?? [""];
    for (const line of pieces) {
      if (y < 42) { page = pdf.addPage([595, 842]); y = 780; header(); }
      page.drawText(line, { x: 40, y, size: 10, font: regular });
      y -= 15;
    }
  }
  const bytes = await pdf.save();
  return new Response(Buffer.from(bytes), {
    headers: { ...noCache, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}.pdf"` },
  });
}

export async function GET(request: Request) {
  if (!botEnabled()) return json({ error: "Recruitment Intelligence is disabled." }, 404);
  const access = await getAuthAccess();
  if (!access) return json({ error: "Unauthorized." }, 401);
  if (!canUseBot(access)) return json({ error: "Recruitment access is required." }, 403);
  const params = new URL(request.url).searchParams;
  if (params.get("view") === "availability") return json({ available: Boolean(access.permissions["chat.view"]) });
  if (params.get("view") === "history") {
    if (!access.permissions["chat.view"]) return json({ error: "Chat access is required." }, 403);
    const history = await query(
      `SELECT id, question, assistant_reply, sources, report_kind AS kind, report_period AS period, created_at
       FROM recruitment_chat_turns
       WHERE user_id=$1 AND conversation_id IS NULL
       ORDER BY id DESC LIMIT 30`,
      [access.user_id]
    ).catch(async () =>
      query(
        `SELECT id, question, report_kind AS kind, report_period AS period, created_at
         FROM recruitment_chat_turns WHERE user_id=$1 ORDER BY id DESC LIMIT 30`,
        [access.user_id]
      )
    );
    return json({ history: history.rows.reverse() });
  }
  if (params.get("view") === "admin") {
    if (!canManage(access)) return json({ error: "Workspace owner or admin access is required." }, 403);
    const [source, sync, issues, targets, schedule, hourlySchedule, groups, recruiters, reviews, deliveries, trail, queueStats] = await Promise.all([
      readSource(),
      query("SELECT * FROM recruitment_sheet_sync_runs ORDER BY id DESC LIMIT 20", []),
      query("SELECT * FROM recruitment_sheet_issues WHERE resolved_at IS NULL ORDER BY acknowledged_at NULLS FIRST,last_seen_at DESC LIMIT 100", []),
      query("SELECT * FROM recruitment_report_targets", []),
      query("SELECT * FROM recruitment_report_schedule ORDER BY local_time,slot_key", []),
      loadHourlySchedule(),
      query("SELECT id,name FROM conversations WHERE type='group' ORDER BY name LIMIT 300", []),
      query("SELECT id,full_name,email FROM users WHERE is_active=TRUE ORDER BY full_name LIMIT 500", []),
      query("SELECT id,source_no,candidate,client,feedback,status_origin,suggested_status FROM recruitment_sheet_submissions WHERE status='REVIEW_REQUIRED' ORDER BY updated_at DESC LIMIT 50", []),
      query("SELECT * FROM recruitment_report_deliveries ORDER BY delivered_at DESC LIMIT 40", []),
      query("SELECT * FROM recruitment_bot_audit ORDER BY id DESC LIMIT 40", []),
      query(
        `SELECT
           COUNT(*) FILTER (WHERE finished_at IS NULL)::int AS queued_count,
           COUNT(*) FILTER (WHERE finished_at IS NULL AND COALESCE(started_at, created_at) < NOW() - INTERVAL '90 seconds')::int AS stuck_count,
           COUNT(*) FILTER (WHERE outcome = 'failed' AND created_at > NOW() - INTERVAL '24 hours')::int AS failed_24h
         FROM recruitment_bot_mentions`,
        []
      ).catch(() => ({ rows: [{ queued_count: 0, stuck_count: 0, failed_24h: 0 }] })),
    ]);
    const stats = queueStats.rows[0] ?? {};
    return json({
      source, ...freshness(source, new Date()), sync: sync.rows, issues: issues.rows, targets: targets.rows,
      schedule: schedule.rows, hourlySchedule, nextHourlyRun: nextHourlyRunLabel(hourlySchedule, new Date()),
      groups: groups.rows, recruiters: recruiters.rows, reviews: reviews.rows,
      deliveries: deliveries.rows, trail: trail.rows,
      deliverySwitch: process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED === "true",
      serviceAccountEmail: process.env.RECRUITMENT_GOOGLE_CLIENT_EMAIL?.trim() || null,
      runtime: {
        botEnabled: botEnabled(),
        deliveryEnabled: process.env.RECRUITMENT_CHAT_DELIVERY_ENABLED === "true",
        chatAiEnabled: process.env.RECRUITMENT_CHAT_AI_ENABLED === "true",
        hasOpenAiKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
        hasRedis: Boolean(process.env.REDIS_URL?.trim()),
        inlineFallback: process.env.RECRUITMENT_INLINE_FALLBACK !== "false",
        googleConfigured: Boolean(process.env.RECRUITMENT_GOOGLE_CLIENT_EMAIL?.trim() && process.env.RECRUITMENT_GOOGLE_PRIVATE_KEY?.trim()),
        googleWriteEnabled: process.env.RECRUITMENT_GOOGLE_WRITE_ENABLED === "true",
        model: getAiModelConfig().recruitmentChatModel,
        queuedMentions: Number(stats.queued_count ?? 0),
        stuckMentions: Number(stats.stuck_count ?? 0),
        failedMentions24h: Number(stats.failed_24h ?? 0),
      },
    });
  }
  const period = z.enum(periods).safeParse(params.get("period") || "today");
  if (!period.success) return json({ error: "Choose a valid reporting period." }, 400);
  const from = params.get("from"), to = params.get("to");
  if ((from && !validDay(from)) || (to && !validDay(to)) || Boolean(from) !== Boolean(to) ||
      (from && to && validDay(from)! > validDay(to)!)) return json({ error: "Choose a valid start and end date." }, 400);
  const filter = (name: string) => params.get(name)?.trim().slice(0, 100) || undefined;
  const result = await report(viewFor(access), period.data, new Date(), {
    from: from ? validDay(from)! : undefined, to: to ? validDay(to)! : undefined,
    recruiter: filter("recruiter"), client: filter("client"), role: filter("role"), stage: filter("stage"),
  });
  const format = params.get("format");
  if (format === "csv" || format === "pdf") {
    await audit({ query }, access.user_id, "report.exported", { period: period.data, format, all: canSeeAll(access) });
    return download(result, format);
  }
  return json({ report: result, manage: canManage(access), alerts: await listAlerts(canSeeAll(access), access.user_id) });
}

async function saveTurn(
  userId: number,
  safeQuestion: string,
  kind: string,
  period: string,
  extra?: { filters?: unknown; boardContext?: unknown; assistantReply?: string | null; sources?: unknown; entityContext?: unknown }
) {
  try {
    await query(
      `INSERT INTO recruitment_chat_turns
       (user_id, question, report_kind, report_period, report_filters, board_context, assistant_reply, sources, entity_context)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8::jsonb,$9::jsonb)`,
      [
        userId, safeQuestion, kind, period,
        JSON.stringify(extra?.filters ?? {}),
        extra?.boardContext ? JSON.stringify(extra.boardContext) : null,
        extra?.assistantReply ?? null,
        JSON.stringify(extra?.sources ?? []),
        extra?.entityContext ? JSON.stringify(extra.entityContext) : null,
      ]
    );
  } catch {
    await query(
      `INSERT INTO recruitment_chat_turns(user_id, question, report_kind, report_period, report_filters, board_context)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
      [userId, safeQuestion, kind, period, JSON.stringify(extra?.filters ?? {}), extra?.boardContext ? JSON.stringify(extra.boardContext) : null]
    ).catch(() => null);
  }
}

export async function POST(request: Request) {
  if (!botEnabled()) return json({ error: "Recruitment Intelligence is disabled." }, 404);
  const access = await getAuthAccess();
  if (!access) return json({ error: "Unauthorized." }, 401);
  if (!canUseBot(access)) return json({ error: "Recruitment access is required." }, 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Check the request or required fields and try again." }, 400);
  const body = parsed.data;
  if (body.action !== "candidate" && body.action !== "question" && body.action !== "ack_alert" && !canManage(access)) {
    return json({ error: "Workspace owner or admin access is required." }, 403);
  }
  try {
    switch (body.action) {
      case "preview": return json(await previewSource(body.source));
      case "save_source":
        await saveSource(body.source, access.user_id);
        return json({ saved: true });
      case "ack_alert": return await acknowledgeAlert(body.key, canManage(access), access.user_id)
        ? json({ saved: true }) : json({ error: "Alert not found." }, 404);
      case "sync": {
        const result = await synchronize(access.user_id);
        await refreshAlerts();
        return json(result, result.error ? 502 : 200);
      }
      case "link":
        await linkApplication(body.submissionId, body.applicationId, access.user_id);
        return json({ saved: true });
      case "threshold":
        if (!await readSource()) return json({ error: "Save a worksheet first." }, 400);
        await transaction(async db => {
          await db.query("UPDATE recruitment_sheet_source SET overdue_hours=$1 WHERE id=1", [body.hours]);
          await audit(db, access.user_id, "alerts.threshold_saved", { hours: body.hours });
        });
        return json({ saved: true });
      case "review": return await reviewFeedback(body.id, body.status, access.user_id)
        ? json({ saved: true }) : json({ error: "Submission not found." }, 404);
      case "acknowledge":
        await transaction(async db => {
          await db.query("UPDATE recruitment_sheet_issues SET acknowledged_at=NOW(),acknowledged_by=$2 WHERE issue_key=$1 AND resolved_at IS NULL", [body.issue, access.user_id]);
          await audit(db, access.user_id, "issue.acknowledged", { issue: body.issue });
        });
        return json({ saved: true });
      case "target":
        if (body.enabled && !body.approved) return json({ error: "Review and approve the report for this destination." }, 400);
        await setTarget(body.audience, body.conversationId, body.enabled, access);
        return json({ saved: true });
      case "preview_target":
        return json({ message: groupText(await report(viewFor(access),
          body.slot === "weekly" ? "previous_week" : body.slot === "monthly" ? "previous_month" : "today"),
        body.audience, slotTitle[body.slot]) });
      case "schedule":
        await transaction(async db => {
          await db.query("UPDATE recruitment_report_schedule SET local_time=$2,enabled=$3 WHERE slot_key=$1", [body.slot, body.localTime, body.enabled]);
          await audit(db, access.user_id, "schedule.saved", { slot: body.slot, time: body.localTime, enabled: body.enabled });
        });
        return json({ saved: true });
      case "hourly_schedule": {
        const s = body.schedule;
        await transaction(async db => {
          await db.query(
            `INSERT INTO recruitment_hourly_schedule
             (id, enabled, start_hour, end_hour, weekdays_only, skip_if_no_change, send_to_recruiting, include_ats_delta, excluded_dates, updated_by, updated_at)
             VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8::text[], $9, NOW())
             ON CONFLICT (id) DO UPDATE SET
               enabled=EXCLUDED.enabled, start_hour=EXCLUDED.start_hour, end_hour=EXCLUDED.end_hour,
               weekdays_only=EXCLUDED.weekdays_only, skip_if_no_change=EXCLUDED.skip_if_no_change,
               send_to_recruiting=EXCLUDED.send_to_recruiting, include_ats_delta=EXCLUDED.include_ats_delta,
               excluded_dates=EXCLUDED.excluded_dates, updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
            [s.enabled, s.startHour, s.endHour, s.weekdaysOnly, s.skipIfNoChange, s.sendToRecruiting, s.includeAtsDelta, s.excludedDates, access.user_id]
          );
          if (s.enabled) {
            await db.query("UPDATE recruitment_report_schedule SET enabled=FALSE WHERE slot_key IN ('pulse-1','pulse-2','pulse-3','pulse-4')");
            await db.query("UPDATE recruitment_report_schedule SET local_time=$1 WHERE slot_key='eod'", [`${String(s.endHour).padStart(2, "0")}:00`]);
          }
          await audit(db, access.user_id, "schedule.hourly_saved", s);
        });
        return json({ saved: true });
      }
      case "create_hourly_group": {
        const created = await createHourlyGroup(body.name, body.memberIds, access);
        return json({ saved: true, ...created });
      }
      case "preview_hourly": {
        const now = new Date();
        const { day, time } = indiaTime(now);
        const h = Number(time.slice(0, 2));
        const pad = (n: number) => String(n).padStart(2, "0");
        const prev = h > 0 ? pad(h - 1) : "00";
        const curr = pad(h);
        const windowLabel = `Hourly Sheet update (${prev}:00–${curr}:00 IST)`;
        const [result, delta, ats] = await Promise.all([
          report(viewFor(access), "today", now),
          hourlyWindowDelta({ query }, `${day}T${prev}:00:00+05:30`, `${day}T${curr}:00:00+05:30`, windowLabel),
          body.includeAtsDelta ? atsDailyDelta({ query }, day) : Promise.resolve(null),
        ]);
        const message = formatHourlyGroupText({
          result,
          audience: body.audience,
          slot: { key: `${day}:hourly:${curr}`, kind: "hourly", hour: h, label: windowLabel, windowFrom: null, windowTo: null },
          allMembersWorkspaceWide: body.audience === "management",
          delta,
          atsDelta: ats,
        });
        return json({ message });
      }
      case "candidate": {
        const result = await searchCandidate(access, body.term);
        await audit({ query }, access.user_id, "candidate.searched", { sheetMatches: result.sheet.length, atsMatches: result.ats.length });
        return json(result);
      }
      case "question": {
        if (!access.permissions["chat.view"]) return json({ error: "Chat access is required." }, 403);
        const now = new Date();
        const safeQuestion = body.question.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]").replace(/(?:\+?\d[ ()-]*){9,}/g, "[phone]");
        const direct = directAtsQuestion(body.question);
        const rosterFollow = isRosterFollowUp(body.question);
        const prior = await query(`SELECT board_context FROM recruitment_chat_turns
          WHERE user_id=$1 AND board_context IS NOT NULL AND created_at>NOW()-INTERVAL '20 minutes' ORDER BY id DESC LIMIT 1`, [access.user_id]);
        const context = readBoardContext(prior.rows[0]?.board_context);

        // 1. Fast zero-LLM deterministic board shortcuts
        const board = direct || rosterFollow ? resolveBoardQuestion(body.question, null, context, now) : null;
        if (board) {
          if (!canReadAts(access, board.question) || (!canSeeAll(access) && board.question.kind === "ats" && board.question.lookup.area === "sheet_outcomes")) {
            return json({ error: "Open the source board for records within your access scope." }, 403);
          }
          const db = { query };
          const date = new Date(board.askedAt);
          const text = board.question.kind === "ats" ? await atsAnswer(db, board.question, date) : await boardAnswer(db, board.question, date);
          const source = boardLink(board.question);
          await saveTurn(access.user_id, safeQuestion, "board", "today", {
            boardContext: board,
            assistantReply: text,
            sources: [{ label: "Open source board", href: source }],
          });
          return json({ answer: text, source, sources: [{ label: "Open source board", href: source }] });
        }

        // 2. Full 6-domain multi-turn AI tool-calling agent
        if (aiAgentEnabled()) {
          const histRes = await query(
            `SELECT question, assistant_reply, entity_context
             FROM recruitment_chat_turns
             WHERE user_id=$1 AND conversation_id IS NULL AND created_at>NOW()-INTERVAL '6 hours'
             ORDER BY id DESC LIMIT 6`,
            [access.user_id]
          ).catch(() => ({ rows: [] as ConversationTurn[] }));
          const history = (histRes.rows as ConversationTurn[]).reverse();
          const result = await runRecruitmentAgent({
            question: body.question,
            history,
            context: { db: { query }, access, surface: "private", askedAt: now },
          });
          if (result.ok) {
            await saveTurn(access.user_id, safeQuestion, "ai", "today", {
              assistantReply: result.reply,
              sources: result.sources,
              entityContext: result.entityContext,
            });
            return json({
              answer: result.reply,
              source: result.sources[0]?.href ?? "/recruitment-intelligence",
              sources: result.sources,
              usedTools: result.usedTools,
            });
          }
          return json({ error: result.message, errorCode: result.errorCode }, result.errorCode === "timeout" ? 504 : 502);
        }

        // 3. Deterministic fallback when AI mode is disabled
        if (rosterFollow) return json({ error: "Which list do you mean? Try ‘Who has interviews today?’" }, 422);
        const term = candidateStatusTerm(body.question);
        if (term) {
          const candidate = await searchCandidate(access, term, { exactName: true });
          await audit({ query }, access.user_id, "candidate.searched", { sheetMatches: candidate.sheet.length, atsMatches: candidate.ats.length });
          await saveTurn(access.user_id, safeQuestion, "candidate", "today", {
            assistantReply: `Looked up candidate: ${term} (${candidate.ats.length} ATS, ${candidate.sheet.length} Sheet matches).`,
            sources: [{ label: "Candidates", href: "/candidates" }],
            entityContext: { candidate_ids: candidate.ats.map(r => Number(r.id)).slice(0, 5) },
          });
          return json({ candidate });
        }
        const last = await query(`SELECT report_kind AS kind,report_period AS period,report_filters AS filters FROM recruitment_chat_turns
          WHERE user_id=$1 AND board_context IS NULL ORDER BY id DESC LIMIT 1`, [access.user_id]);
        const previous = last.rows[0] as { kind: Kind; period: Period; filters: ReportFilters } | undefined;
        const intent = interpret(stripBotMention(body.question), previous);
        if (!intent.kind || !kinds.includes(intent.kind)) {
          return json({ error: "Try a daily update, client report, pending feedback, interviews, or joining status. Enable RECRUITMENT_CHAT_AI_ENABLED for full natural-language Q&A across all boards." }, 422);
        }
        const result = await report(viewFor(access), intent.period, now, intent.filters);
        await saveTurn(access.user_id, safeQuestion, intent.kind, intent.period, {
          filters: intent.filters,
          assistantReply: `Report: ${intent.kind} (${intent.period})`,
          sources: [{ label: "Recruitment Intelligence", href: "/recruitment-intelligence" }],
        });
        return json({ report: result, ...intent });
      }
    }
  } catch (error) {
    const message = error instanceof Error && !("code" in error) ? error.message : "This recruitment request could not be completed.";
    return json({ error: message }, 400);
  }
}

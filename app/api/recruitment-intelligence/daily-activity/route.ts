import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { indiaTime, validDay } from "@/lib/recruitmentIntelligence/domain";
import { buildRecruiterSheetTemplateCsv, dailyActivityToCsv, getDailyRecruiterActivity, RECRUITER_FEEDBACK_DROPDOWNS, RECRUITER_SHEET_HEADERS } from "@/lib/recruitmentIntelligence/dailyActivity";
import { canManage, canSeeAll, canUseBot } from "@/lib/recruitmentIntelligence/report";
import { pushDailyActivityToSheet } from "@/lib/recruitmentIntelligence/sheetWrite";
import { audit, botEnabled, readSource } from "@/lib/recruitmentIntelligence/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };

const pushSchema = z.object({
  action: z.literal("push_sheet"),
  from: z.string().optional(),
  to: z.string().optional(),
  tabName: z.string().trim().max(80).optional(),
});

export async function GET(request: Request) {
  if (!botEnabled()) return NextResponse.json({ error: "Recruitment Intelligence is disabled." }, { status: 404, headers: noCache });
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: noCache });
  if (!canUseBot(access)) return NextResponse.json({ error: "Recruitment access is required." }, { status: 403, headers: noCache });

  const params = new URL(request.url).searchParams;
  if (params.get("template") === "csv") {
    const csv = buildRecruiterSheetTemplateCsv();
    return new Response(csv, {
      headers: {
        ...noCache,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="aasthix-recruiter-daily-activity-template.csv"',
      },
    });
  }

  const today = indiaTime(new Date()).day;
  const dateParam = params.get("date");
  const fromParam = params.get("from") || dateParam || today;
  const toParam = params.get("to") || dateParam || fromParam;
  const from = validDay(fromParam);
  const to = validDay(toParam);
  if (!from || !to || from > to) {
    return NextResponse.json({ error: "Choose a valid IST date range." }, { status: 400, headers: noCache });
  }

  const data = await getDailyRecruiterActivity({
    from,
    to,
    all: canSeeAll(access),
    userId: access.user_id,
  });

  if (params.get("format") === "csv") {
    await audit({ query }, access.user_id, "daily_activity.exported", { from, to, all: canSeeAll(access) }).catch(() => null);
    return new Response(dailyActivityToCsv(from, to, data.rows), {
      headers: {
        ...noCache,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="recruiter-daily-activity-${from}-${to}.csv"`,
      },
    });
  }

  return NextResponse.json(
    {
      ...data,
      headers: RECRUITER_SHEET_HEADERS,
      feedbackDropdowns: RECRUITER_FEEDBACK_DROPDOWNS,
      googleWriteEnabled: process.env.RECRUITMENT_GOOGLE_WRITE_ENABLED === "true",
    },
    { headers: noCache }
  );
}

export async function POST(request: Request) {
  if (!botEnabled()) return NextResponse.json({ error: "Recruitment Intelligence is disabled." }, { status: 404, headers: noCache });
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: noCache });
  if (!canManage(access)) return NextResponse.json({ error: "Workspace owner or admin access is required." }, { status: 403, headers: noCache });

  const parsed = pushSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid push request." }, { status: 400, headers: noCache });

  const source = await readSource();
  if (!source?.spreadsheet_id) {
    return NextResponse.json({ error: "Connect and save a Google Sheet first." }, { status: 400, headers: noCache });
  }

  const today = indiaTime(new Date()).day;
  const from = validDay(parsed.data.from || today);
  const to = validDay(parsed.data.to || parsed.data.from || today);
  if (!from || !to || from > to) {
    return NextResponse.json({ error: "Choose a valid IST date range." }, { status: 400, headers: noCache });
  }

  try {
    const activity = await getDailyRecruiterActivity({ from, to, all: true, userId: access.user_id });
    const result = await pushDailyActivityToSheet({
      spreadsheetId: source.spreadsheet_id,
      tabName: parsed.data.tabName,
      from,
      to,
      rows: activity.rows,
    });
    await audit({ query }, access.user_id, "daily_activity.sheet_pushed", { from, to, ...result }).catch(() => null);
    return NextResponse.json({ ok: true, ...result, from, to }, { headers: noCache });
  } catch (error) {
    console.error("POST /api/recruitment-intelligence/daily-activity", error);
    return NextResponse.json({ error: "Could not push daily activity to Google Sheet." }, { status: 502, headers: noCache });
  }
}

import { z } from "zod";
import type { AuthAccess } from "../rbac";
import { canReadBoard, clean, interviewCountPeriods, type BoardQuestion } from "./board";
import { indiaTime, offsetDay } from "./domain";
import type { Sql } from "./sync";

export const atsAreas = ["jobs", "requisitions", "candidates", "pipeline", "interviews", "screening", "workload", "onboarding", "sheet_outcomes"] as const;
const stages = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;
export const atsLookup = z.object({
  area: z.enum(atsAreas),
  mode: z.enum(["list", "count"]),
  filter: z.string().trim().max(100).nullable(),
  status: z.enum(["open", "draft", "closed", "pending", "submitted", "expired", "approved", "rejected", "cancelled", "sent", "in_progress", "exported", "revoked", "offer", "joining"]).nullable(),
  stage: z.enum(stages).nullable(),
  period: z.enum(interviewCountPeriods).nullable(),
  relation: z.enum(["none", "without_stage", "with_interview"]).nullable(),
}).strict();

export type AtsLookup = z.infer<typeof atsLookup>;
export type AtsQuestion = BoardQuestion | { kind: "ats"; lookup: AtsLookup };

export function canReadAts(access: AuthAccess, question: AtsQuestion) {
  if (question.kind !== "ats") {
    return canReadBoard(access, question) && (!question.roster || access.permissions["candidates.view"]) &&
      (!(question.job || question.roster) || access.permissions["jobs.view"]);
  }
  const { area, relation } = question.lookup;
  const p = access.permissions;
  if (area === "jobs") return p["jobs.view"] && (!relation || relation === "none" ||
    (p["pipeline.view"] && (relation !== "with_interview" || p["interviews.view"])));
  if (area === "requisitions") return p["jobs.view"] && p["approvals.manage"];
  if (area === "candidates") return p["candidates.view"];
  if (area === "sheet_outcomes") return p["candidates.view"] && p["pipeline.view"];
  return p["candidates.view"] && p["jobs.view"] && p["pipeline.view"] && (area !== "workload" || p["analytics.view"]);
}

export function lookupQuestion(lookup: AtsLookup): AtsQuestion | null {
  if (lookup.area === "interviews") return lookup.period && !lookup.status && !lookup.stage && (!lookup.relation || lookup.relation === "none") ? {
    kind: "interviews", time: lookup.period, roster: lookup.mode === "list", job: lookup.filter ?? undefined,
  } : null;
  if (lookup.area === "pipeline" && (lookup.period || lookup.status || (lookup.relation && lookup.relation !== "none"))) return null;
  if (lookup.area === "pipeline") return {
    kind: "pipeline", roster: lookup.mode === "list", stage: lookup.stage ?? undefined, job: lookup.filter ?? undefined,
  };
  if (lookup.area === "jobs" && lookup.relation === "with_interview" && (lookup.period !== "today" && lookup.period !== "tomorrow" && lookup.period !== "yesterday")) return null;
  if (lookup.area === "jobs" && lookup.period && lookup.relation !== "with_interview") return null;
  if (lookup.area === "jobs" && lookup.relation === "without_stage" && !lookup.stage) return null;
  if (lookup.period && lookup.area !== "jobs") return null;
  if (lookup.area !== "jobs" && (lookup.stage || (lookup.relation && lookup.relation !== "none"))) return null;
  const allowedStatus: Partial<Record<AtsLookup["area"], string[]>> = {
    jobs:["open","draft","closed"],requisitions:["pending","approved","rejected","cancelled"],screening:["pending","submitted","expired"],
    onboarding:["sent","in_progress","submitted","exported","revoked","expired"],sheet_outcomes:["offer","joining"],
  };
  if (lookup.status && !allowedStatus[lookup.area]?.includes(lookup.status)) return null;
  if (lookup.area === "sheet_outcomes" && !lookup.status) return null;
  return { kind: "ats", lookup };
}

export function simpleAtsQuestion(text: string): AtsQuestion | null {
  const jobs = /^(?:(?:show|list)(?: me)?|how many|what are) (?:the )?(open|closed|draft) (?:jobs|roles|requisitions)(?: (?:do we have|are there))?[?.!]*$/i.exec(text.trim());
  return jobs ? lookupQuestion(atsLookup.parse({area:"jobs", mode: /^how many/i.test(text) ? "count" : "list", status: jobs[1].toLowerCase(), filter:null,stage:null,period:null,relation:null})) : null;
}

export function boardLink(question: AtsQuestion) {
  if (question.kind === "interviews") return question.time === "today" ? "/interviews?preset=today" : "/interviews";
  if (question.kind === "pipeline") return "/pipeline";
  return { jobs:"/jobs", requisitions:"/jobs?view=requisition", candidates:"/candidates", pipeline:"/pipeline", interviews:"/interviews", screening:"/screening", workload:"/analytics", onboarding:"/pipeline?stage=Selected", sheet_outcomes:"/recruitment-intelligence" }[question.lookup.area];
}

export async function atsAnswer(db: Sql, { lookup }: Extract<AtsQuestion, {kind:"ats"}>, askedAt: Date) {
  const { area, filter, status, stage, period, relation, mode } = lookup;
  const day = offsetDay(indiaTime(askedAt).day, period === "tomorrow" ? 1 : period === "yesterday" ? -1 : 0);
  const jobMatch = "($1::text IS NULL OR strpos(lower(j.title||' '||j.company),lower($1))>0)";
  let sql: string;
  let params: unknown[];
  let title: string;
  switch (area) {
    case "jobs":
      title = "ATS jobs";
      sql = `SELECT j.title AS name,j.company AS detail,j.status AS state,COUNT(*) OVER()::int AS total FROM jobs j
        WHERE ${jobMatch} AND ($2::text IS NULL OR lower(j.status)=$2)
          AND ($3::text IS DISTINCT FROM 'without_stage' OR NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=j.id AND a.stage=$4))
          AND ($3::text IS DISTINCT FROM 'with_interview' OR EXISTS (SELECT 1 FROM applications a WHERE a.job_id=j.id
            AND a.stage='Interview' AND a.interview_scheduled AND COALESCE(a.interview_substatus,'') IN ('','scheduled')
            AND a.interview_datetime>=($5::date::timestamp AT TIME ZONE 'Asia/Kolkata')
            AND a.interview_datetime<(($5::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
        ORDER BY j.updated_at DESC,j.id DESC LIMIT 12`;
      params=[filter,status,relation,stage,day];
      break;
    case "candidates":
      title = "ATS candidates";
      sql = `SELECT c.full_name AS name,c.location AS detail,c.skills AS state,COUNT(*) OVER()::int AS total FROM candidates c
        WHERE ($1::text IS NULL OR strpos(lower(concat_ws(' ',c.full_name,c.location,c.skills)),lower($1))>0)
        ORDER BY c.updated_at DESC,c.id DESC LIMIT 12`;
      params=[filter];
      break;
    case "requisitions":
      title = "ATS requisition approvals (latest per job)";
      sql = `SELECT j.title AS name,j.company AS detail,r.status AS state,COUNT(*) OVER()::int AS total
        FROM jobs j JOIN LATERAL (SELECT status FROM approval_requests a WHERE a.job_id=j.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) r ON TRUE
        WHERE ${jobMatch} AND ($2::text IS NULL OR r.status=$2) ORDER BY j.updated_at DESC,j.id DESC LIMIT 12`;
      params=[filter,status];
      break;
    case "screening":
      title = "ATS screening tests (latest per application)";
      sql = `SELECT c.full_name AS name,j.title AS detail,s.status AS state,COUNT(*) OVER()::int AS total
        FROM applications a JOIN jobs j ON j.id=a.job_id JOIN candidates c ON c.id=a.candidate_id
        JOIN LATERAL (SELECT status FROM screening_tests t WHERE t.application_id=a.id ORDER BY t.created_at DESC,t.id DESC LIMIT 1) s ON TRUE
        WHERE ${jobMatch} AND ($2::text IS NULL OR s.status=$2) ORDER BY a.updated_at DESC,a.id DESC LIMIT 12`;
      params=[filter,status];
      break;
    case "workload":
      title = "ATS recruiter workload (active applications)";
      sql = `SELECT COALESCE(u.full_name,'Unassigned') AS name,COUNT(*)::int AS detail,
        COUNT(*) OVER()::int AS total FROM applications a LEFT JOIN users u ON u.id=a.assigned_recruiter_user_id
        WHERE COALESCE(a.stage,a.status) NOT IN ('Selected','Rejected','Closed','Joined','Hired','Screening Failed')
        AND ($1::text IS NULL OR strpos(lower(u.full_name),lower($1))>0)
        GROUP BY u.id,u.full_name ORDER BY COUNT(*) DESC,name LIMIT 12`;
      params=[filter];
      break;
    case "onboarding":
      title = "ATS onboarding packets (latest per application)";
      sql = `SELECT c.full_name AS name,j.title AS detail,p.status AS state,COUNT(*) OVER()::int AS total
        FROM applications a JOIN jobs j ON j.id=a.job_id JOIN candidates c ON c.id=a.candidate_id
        JOIN LATERAL (SELECT status FROM application_onboarding_packets p WHERE p.application_id=a.id ORDER BY p.created_at DESC,p.id DESC LIMIT 1) p ON TRUE
        WHERE ${jobMatch} AND ($2::text IS NULL OR p.status=$2) ORDER BY a.updated_at DESC,a.id DESC LIMIT 12`;
      params=[filter,status];
      break;
    case "sheet_outcomes": {
      const freshness=await db.query("SELECT last_success_at,interval_minutes,worksheet FROM recruitment_sheet_source WHERE id=1");
      const sheet=freshness.rows[0];
      if (!sheet?.last_success_at || Date.now()-new Date(sheet.last_success_at).getTime() > Math.max(15,Number(sheet.interval_minutes)*3)*60_000) {
        return "Aasthix AI · The Sheet snapshot is unavailable or stale. No current offer or joining total can be confirmed from it.";
      }
      title = `Synced Google Sheet · ${clean(sheet.worksheet)} · ${new Date(sheet.last_success_at).toISOString()} · Check that this is your live recruiting worksheet`;
      sql = `SELECT s.candidate AS name,concat_ws(' · ',s.client,s.role) AS detail,s.status AS state,COUNT(*) OVER()::int AS total
        FROM recruitment_sheet_submissions s WHERE s.missing_since IS NULL
        AND (($2='offer' AND s.status LIKE 'OFFER_%') OR ($2='joining' AND s.status IN ('JOINING_PENDING','JOINED')))
        AND ($1::text IS NULL OR strpos(lower(concat_ws(' ',s.client,s.role,s.candidate)),lower($1))>0)
        ORDER BY s.submitted_on DESC,s.id DESC LIMIT 12`;
      params=[filter,status];
      break;
    }
    default:
      return "Aasthix AI · I couldn’t verify that lookup on the ATS.";
  }
  const {rows}=await db.query(sql,params);
  const total=Number(rows[0]?.total ?? 0);
  return [`Aasthix AI · ${title} · ${total} matching ${area === "workload" ? "recruiter groups" : "records"}`,
    ...mode === "list" ? rows.map(r => [r.name, r.detail, r.state].filter(value => value != null && value !== "").map(clean).join(" · ")) : [],
    ...mode === "list" && total > rows.length ? ["Showing the first 12. Open the source board for the full list."] : [],
  ].join("\n");
}

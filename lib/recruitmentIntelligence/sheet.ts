import { createHash, sign } from "node:crypto";
import { z } from "zod";
import { classifyRules, ctcPaise, identityKey, normalizeEmail, normalizeLabel, normalizePhone, noticeDays, validDay } from "./domain";

const aliases = {
  source_no: ["S.No", "Serial Number", "Submission ID", "Sl No"],
  date: ["Date", "Submission Date", "Submitted On"],
  recruiter: ["Recruiter Name", "Recruiter", "Submitted By"],
  client: ["Client", "Client Name", "Company"],
  role: ["Role", "Position", "Requirement", "Job Title"],
  location: ["Location", "Work Location"],
  candidate: ["Candidate Name", "Candidate", "Full Name"],
  email: ["Email", "Email Address", "Candidate Email"],
  contact: ["Contact", "Phone", "Mobile Number", "Contact Number"],
  current_ctc: ["Current CTC", "Current Salary"],
  expected_ctc: ["Expected CTC", "Expected Salary"],
  notice_period: ["Notice Period", "Availability"],
  feedback: ["Client Feedback", "Feedback", "Status", "Client Status"],
};
type Column = keyof typeof aliases;
const columns = Object.keys(aliases) as Column[];
const required = ["source_no", "date", "recruiter", "client", "role", "candidate"] as const;

export const sourceSchema = z.object({
  spreadsheet: z.string().trim().min(1).max(500),
  worksheet: z.string().trim().min(1).max(100),
  header_row: z.number().int().min(1).max(100),
  column_mapping: z.record(z.enum(columns as [Column, ...Column[]]), z.string().trim().min(1).max(100)),
  recruiter_mapping: z.record(z.string().trim().min(1).max(140), z.number().int().positive().safe()),
  sync_enabled: z.boolean(),
  interval_minutes: z.number().int().min(5).max(120),
}).strict();
export type SourceInput = z.infer<typeof sourceSchema>;
export type Source = Omit<SourceInput, "spreadsheet"> & {
  spreadsheet_id: string;
  last_attempt_at: Date | null;
  overdue_hours?: number;
  last_success_at: Date | null;
};
export function spreadsheetId(value: string) {
  const id = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:[/?#].*)?$/.exec(value)?.[1] ?? value;
  if (!/^[\w-]{15,150}$/.test(id)) throw new Error("Enter a Google spreadsheet URL or ID.");
  return id;
}

const scope = "https://www.googleapis.com/auth/spreadsheets.readonly";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
let tokenCache: { token: string; until: number } | undefined;
async function googleRequest(url: string, init: RequestInit, operation: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
      if (response.ok) return await response.json();
      if (response.status !== 429 && response.status !== 408 && response.status < 500) {
        throw new Error(`${operation} failed (Google HTTP ${response.status}). Check the Sheet, worksheet and service account access.`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("(Google HTTP")) throw error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt + Math.random() * 250));
  }
  throw new Error(`${operation} timed out or Google temporarily limited the request. Retry later.`);
}

async function accessToken() {
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;
  const email = process.env.RECRUITMENT_GOOGLE_CLIENT_EMAIL?.trim();
  const key = process.env.RECRUITMENT_GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!email || !key) throw new Error("Configure the Google service account on the server.");
  const now = Math.floor(Date.now() / 1000);
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const jwt = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: email, scope, aud: tokenEndpoint, iat: now, exp: now + 3600 })}`;
  let signature: string;
  try { signature = sign("RSA-SHA256", Buffer.from(jwt), key).toString("base64url"); }
  catch { throw new Error("The Google service account private key is invalid."); }
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${jwt}.${signature}` });
  const response = await googleRequest(tokenEndpoint, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } }, "Google sign-in");
  if (typeof response.access_token !== "string") throw new Error("Google did not return an access token.");
  tokenCache = { token: response.access_token, until: Date.now() + (Number(response.expires_in || 3600) - 60) * 1000 };
  return tokenCache.token;
}

export async function readSheet(source: Source): Promise<unknown[][]> {
  const token = await accessToken();
  const worksheet = `'${source.worksheet.replace(/'/g, "''")}'!A:AZ`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${source.spreadsheet_id}/values/${encodeURIComponent(worksheet)}?valueRenderOption=FORMATTED_VALUE`;
  const response = await googleRequest(url, { headers: { Authorization: `Bearer ${token}` } }, "Sheet read");
  if (!Array.isArray(response.values)) throw new Error("The worksheet has no readable header or rows.");
  if (response.values.length > 25000) throw new Error("The pilot worksheet exceeds 25,000 rows. Contact the workspace owner.");
  return response.values;
}

const str = (value: unknown, max = 200) => String(value ?? "").trim().slice(0, max);
export function redactFeedback(value: string) {
  return value.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(?:\+?\d[ ()-]*){9,}/g, "[phone]")
    .replace(/https?:\/\/\S+/gi, "[link]");
}
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type SheetIssue = { type: string; sourceNo: string | null; row: number | null; key: string };
export function sheetIssue(type: string, sourceNo: string | null, row: number | null): SheetIssue {
  return { type, sourceNo, row, key: digest([type, sourceNo, sourceNo ? null : row]) };
}

export function normalizeSheet(values: unknown[][], source: Source) {
  const headers = values[source.header_row - 1]?.map(value => str(value)) ?? [];
  if (!headers.some(Boolean)) throw new Error("The configured header row is empty.");
  const normalized = headers.map(normalizeLabel);
  const indexes = new Map<Column, number>();
  for (const column of columns) {
    const options = source.column_mapping[column] ? [source.column_mapping[column]!] : aliases[column];
    const labels = options.map(normalizeLabel);
    const matches = normalized.flatMap((header, index) => header && labels.includes(header) ? [index] : []);
    if (matches.length > 1) throw new Error(`More than one column matches ${column}. Set an exact mapping.`);
    if (matches.length === 1) indexes.set(column, matches[0]);
  }
  const missing = required.filter(column => !indexes.has(column));
  if (missing.length) throw new Error(`Required columns missing: ${missing.join(", ")}.`);
  if (new Set(indexes.values()).size !== indexes.size) throw new Error("A source column cannot map to more than one field.");
  const issues: SheetIssue[] = [];
  const mapping = new Map(Object.entries(source.recruiter_mapping).map(([name, id]) => [normalizeLabel(name), id]));
  const sourceNumbers = new Set<string>();
  const duplicateIds = new Set<string>();
  const data = values.slice(source.header_row);
  for (const row of data) {
    const id = str(row[indexes.get("source_no")!], 500);
    if (!id) continue;
    if (sourceNumbers.has(id)) duplicateIds.add(id);
    sourceNumbers.add(id);
  }
  const rows = data.flatMap((row, index) => {
    if (!row.some(value => str(value))) return [];
    const rowNumber = index + source.header_row + 1;
    const get = (field: Column, max?: number) => str(row[indexes.get(field) ?? -1], max);
    const sourceNo = get("source_no", 500);
    const flag = (type: string) => issues.push(sheetIssue(type, sourceNo || null, rowNumber));
    if (!sourceNo || sourceNo.length > 100) { flag("Invalid or missing S.No"); return []; }
    if (duplicateIds.has(sourceNo)) { flag("Duplicate S.No"); return []; }
    const date = validDay(get("date"));
    if (!date) { flag("Invalid submission date"); return []; }
    const candidate = get("candidate"), recruiter = get("recruiter"), client = get("client"), role = get("role");
    if (!candidate || !recruiter || !client || !role) { flag("Missing required field"); return []; }
    const recruiterId = mapping.get(normalizeLabel(recruiter)) ?? null;
    if (!recruiterId) flag("Recruiter mapping required");
    const email = normalizeEmail(get("email")), phone = normalizePhone(get("contact"));
    const feedback = redactFeedback(get("feedback", 2000));
    const notice = noticeDays(get("notice_period"));
    const currentCtc = ctcPaise(get("current_ctc")), expectedCtc = ctcPaise(get("expected_ctc"));
    if (get("notice_period") && notice === null) flag("Unrecognized notice period");
    if ((get("current_ctc") && currentCtc === null) || (get("expected_ctc") && expectedCtc === null)) flag("Unrecognized CTC format");
    const fields = {
      submitted_on: date, recruiter, recruiter_user_id: recruiterId, client, role, candidate,
      location: get("location"), email_key: email ? identityKey(`email:${email}`) : null,
      phone_key: phone.length >= 8 && phone.length <= 15 ? identityKey(`phone:${phone}`) : null,
      notice_days: notice, current_ctc_paise: currentCtc, expected_ctc_paise: expectedCtc, feedback,
    };
    return [{ sourceNo, rowNumber, fields, fingerprint: digest(fields), classified: classifyRules(feedback) }];
  });
  return { headers, mapping: Object.fromEntries([...indexes].map(([key, index]) => [key, headers[index]])), rows, issues, sourceNumbers };
}

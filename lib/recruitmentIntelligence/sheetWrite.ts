import { sign } from "node:crypto";
import type { DailyActivityRow } from "./dailyActivity";

const WRITE_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
let writeTokenCache: { token: string; until: number } | undefined;

export function googleWriteEnabled() {
  return process.env.RECRUITMENT_GOOGLE_WRITE_ENABLED === "true";
}

async function getWriteToken(): Promise<string> {
  if (writeTokenCache && writeTokenCache.until > Date.now()) return writeTokenCache.token;
  const email = process.env.RECRUITMENT_GOOGLE_CLIENT_EMAIL?.trim();
  const key = process.env.RECRUITMENT_GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!email || !key) throw new Error("Configure RECRUITMENT_GOOGLE_CLIENT_EMAIL and RECRUITMENT_GOOGLE_PRIVATE_KEY on the server.");
  const now = Math.floor(Date.now() / 1000);
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const jwt = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: email, scope: WRITE_SCOPE, aud: TOKEN_ENDPOINT, iat: now, exp: now + 3600 })}`;
  const signature = sign("RSA-SHA256", Buffer.from(jwt), key).toString("base64url");
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${jwt}.${signature}` });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    body,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`Google write sign-in failed (HTTP ${res.status}).`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error("Google did not return a write access token.");
  writeTokenCache = { token: json.access_token, until: Date.now() + (Number(json.expires_in || 3600) - 60) * 1000 };
  return writeTokenCache.token;
}

const HEADERS = [
  "From (IST)", "To (IST)", "Recruiter User ID", "Recruiter", "Email",
  "Candidates Added", "Submissions", "Stage Moves", "Screening Sent",
  "Interviews Scheduled", "Interviews Completed", "Selected", "Emails Sent", "Synced At (IST)",
];

async function sheetsFetch(url: string, init: RequestInit, token: string, label: string) {
  const res = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    throw new Error(`${label} failed (Google HTTP ${res.status}). Verify the service account has Editor access on the spreadsheet.`);
  }
  return res.json();
}

export async function pushDailyActivityToSheet(input: {
  spreadsheetId: string;
  tabName?: string;
  from: string;
  to: string;
  rows: DailyActivityRow[];
}): Promise<{ pushed: number; tabName: string }> {
  if (!googleWriteEnabled()) {
    throw new Error("ATS → Google Sheet write is disabled. Set RECRUITMENT_GOOGLE_WRITE_ENABLED=true and grant Editor access to the service account.");
  }
  const tabName = (input.tabName || "Daily Activity Summary").replace(/['\[\]*?:/\\]/g, " ").trim().slice(0, 80) || "Daily Activity Summary";
  const token = await getWriteToken();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${input.spreadsheetId}`;

  // Ensure worksheet tab exists
  const meta = (await sheetsFetch(`${base}?fields=sheets.properties.title`, { method: "GET" }, token, "Sheet metadata")) as {
    sheets?: { properties?: { title?: string } }[];
  };
  const exists = (meta.sheets ?? []).some((s) => s.properties?.title === tabName);
  if (!exists) {
    await sheetsFetch(`${base}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title: tabName } } }] }),
    }, token, "Create tab");
  }

  const range = `'${tabName.replace(/'/g, "''")}'!A:N`;
  const existing = (await sheetsFetch(`${base}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`, { method: "GET" }, token, "Read existing activity")) as {
    values?: string[][];
  };
  const values: string[][] = Array.isArray(existing.values) && existing.values.length > 0 ? existing.values : [HEADERS];
  if (values[0]?.[0] !== HEADERS[0]) values.unshift(HEADERS);

  const syncedAt = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(new Date());
  const rowIndexByKey = new Map<string, number>();
  for (let i = 1; i < values.length; i++) {
    const k = `${values[i][0] ?? ""}|${values[i][1] ?? ""}|${values[i][2] ?? ""}`;
    rowIndexByKey.set(k, i);
  }

  const safeCell = (v: string | number) => {
    const s = String(v);
    return /^[\s\uFEFF]*[=+@-]/.test(s) ? `'${s}` : s;
  };

  for (const r of input.rows) {
    const nextRow = [
      input.from, input.to, String(r.user_id), safeCell(r.recruiter), safeCell(r.email),
      String(r.candidates_added), String(r.submissions), String(r.stage_moves), String(r.screening_sent),
      String(r.interviews_scheduled), String(r.interviews_completed), String(r.selected), String(r.emails_sent), syncedAt,
    ];
    const key = `${input.from}|${input.to}|${r.user_id}`;
    const idx = rowIndexByKey.get(key);
    if (idx !== undefined) values[idx] = nextRow;
    else {
      rowIndexByKey.set(key, values.length);
      values.push(nextRow);
    }
  }

  await sheetsFetch(
    `${base}/values/${encodeURIComponent(`'${tabName.replace(/'/g, "''")}'!A1:N${values.length}`)}?valueInputOption=USER_ENTERED`,
    { method: "PUT", body: JSON.stringify({ values }) },
    token,
    "Write activity rows"
  );

  return { pushed: input.rows.length, tabName };
}

import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { escapeSqlLike } from "@/lib/chat/uploadStorage";
import { BOT_EMAIL } from "@/lib/recruitmentIntelligence/delivery";
import { botEnabled } from "@/lib/recruitmentIntelligence/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MentionRow = { id: number; full_name: string; email: string | null };

export async function GET(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") || "").trim().slice(0, 120);
    const limitRaw = Number(searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 25) : 8;
    if (q.length < 1) {
      return NextResponse.json({ users: [], candidates: [] });
    }

    const pattern = `%${escapeSqlLike(q)}%`;
    const usersRes = await query(
      `SELECT id, full_name, email
       FROM users
       WHERE is_active = TRUE
         AND (full_name ILIKE $1 ESCAPE '\\' OR email ILIKE $1 ESCAPE '\\')
       ORDER BY full_name
       LIMIT $2`,
      [pattern, limit]
    );

    const canViewCandidates =
      access.permissions?.["candidates.view"] === true ||
      ["admin", "workspace_owner", "owner"].includes(String(access.role || "").toLowerCase());

    const candidatesRes = canViewCandidates
      ? await query(
          `SELECT c.id, c.full_name, c.email
           FROM candidates c
           WHERE (c.full_name ILIKE $1 ESCAPE '\\' OR COALESCE(c.email, '') ILIKE $1 ESCAPE '\\')
             AND ${candidateAccessPredicate("c", "$3")}
           ORDER BY c.full_name
           LIMIT $2`,
          [pattern, limit, access.user_id]
        )
      : { rows: [] as MentionRow[] };

    const botSuggestions: Array<{ type: string; id: number; label: string; sublabel: string }> = [];
    if (botEnabled() && /^aasthix|^ai$|^bot$/i.test(q.replace(/\s+/g, " "))) {
      const botRes = await query(`SELECT id FROM users WHERE email = $1 LIMIT 1`, [BOT_EMAIL]).catch(() => ({
        rows: [] as { id: number }[],
      }));
      const botId = Number(botRes.rows[0]?.id);
      if (Number.isFinite(botId) && botId > 0) {
        botSuggestions.push({
          type: "user",
          id: botId,
          label: "Aasthix AI",
          sublabel: "Recruitment assistant · ask about any ATS board",
        });
      }
    }

    return NextResponse.json(
      {
        users: [
          ...botSuggestions,
          ...(usersRes.rows as MentionRow[]).map((row) => ({
            type: "user",
            id: Number(row.id),
            label: String(row.full_name || row.email || ""),
            sublabel: String(row.email || ""),
          })),
        ],
        candidates: (candidatesRes.rows as MentionRow[]).map((row) => ({
          type: "candidate",
          id: Number(row.id),
          label: String(row.full_name),
          sublabel: String(row.email || ""),
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("chat/mentions GET", error);
    return NextResponse.json({ error: "Failed to load mention suggestions" }, { status: 500 });
  }
}

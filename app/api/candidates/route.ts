import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { refreshResumeEmbeddingForCandidate } from "@/lib/candidates/refreshResumeEmbedding";
import { persistCandidateDerivedProfile } from "@/lib/candidateDerivedProfileDb";
import { parseResumeBuffer } from "@/lib/resumeParser";
import { buildResumeBlobRecord } from "@/lib/resumeStorage";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { parseOptionalNonNegativeSalary, validateResumeFile } from "@/lib/candidates/piiRedaction";
import { parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";
import { writeAuditLog } from "@/lib/auditLog";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";

type ParsedCandidatePayload = {
  validationError?: string;
  id?: unknown;
  full_name: string;
  email: string;
  phone?: string | null;
  linkedin_url?: string | null;
  website_url?: string | null;
  location?: string | null;
  skills?: string | null;
  current_salary?: number | null;
  expected_salary?: number | null;
  notice_period?: string | null;
  experience_summary?: string | null;
  source?: string | null;
  resume_url?: string | null;
  resume_text?: string | null;
  resume_file_name?: string | null;
  resume_file_type?: string | null;
  resume_file_size?: number | null;
  resume_blob?: Buffer | null;
};

async function parseCandidatePayload(request: Request): Promise<ParsedCandidatePayload> {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("resume_file");
    const resumeFile = file instanceof File ? file : null;
    if (resumeFile) {
      const check = validateResumeFile(resumeFile);
      if (!check.ok) {
        return { validationError: check.error, full_name: "", email: "" };
      }
    }
    const curSal = parseOptionalNonNegativeSalary(form.get("current_salary"), "Current salary");
    if (!curSal.ok) return { validationError: curSal.error, full_name: "", email: "" };
    const expSal = parseOptionalNonNegativeSalary(form.get("expected_salary"), "Expected salary");
    if (!expSal.ok) return { validationError: expSal.error, full_name: "", email: "" };

    const resumeBytes = resumeFile ? Buffer.from(await resumeFile.arrayBuffer()) : null;
    const parsedResume =
      resumeFile && resumeBytes ? await parseResumeBuffer(resumeFile.name || "resume", resumeBytes) : null;
    const resumeRecord = await buildResumeBlobRecord({
      resumeUrl:
        parsedResume?.resume_url ??
        (typeof form.get("resume_url") === "string" ? String(form.get("resume_url")) : null),
      resumeText:
        parsedResume?.resume_text ??
        (typeof form.get("resume_text") === "string" ? String(form.get("resume_text")) : null),
      fileName: resumeFile?.name ?? null,
      fileType: resumeFile?.type ?? null,
      fileBytes: resumeBytes,
    });
    return {
      id: form.get("id"),
      full_name: typeof form.get("full_name") === "string" ? String(form.get("full_name")).trim() : "",
      email: typeof form.get("email") === "string" ? String(form.get("email")).trim() : "",
      phone: typeof form.get("phone") === "string" ? String(form.get("phone")).trim() || null : null,
      linkedin_url: typeof form.get("linkedin_url") === "string" ? String(form.get("linkedin_url")).trim() || null : null,
      website_url: typeof form.get("website_url") === "string" ? String(form.get("website_url")).trim() || null : null,
      location: typeof form.get("location") === "string" ? String(form.get("location")).trim() || null : null,
      skills: typeof form.get("skills") === "string" ? String(form.get("skills")).trim() || null : null,
      current_salary: curSal.value,
      expected_salary: expSal.value,
      notice_period: typeof form.get("notice_period") === "string" ? String(form.get("notice_period")).trim() || null : null,
      experience_summary: typeof form.get("experience_summary") === "string" ? String(form.get("experience_summary")).trim() || null : null,
      source: typeof form.get("source") === "string" ? String(form.get("source")).trim() || null : null,
      ...resumeRecord,
    };
  }

  const body = await request.json();
  const curSal = parseOptionalNonNegativeSalary(body?.current_salary, "Current salary");
  if (!curSal.ok) return { validationError: curSal.error, full_name: "", email: "" };
  const expSal = parseOptionalNonNegativeSalary(body?.expected_salary, "Expected salary");
  if (!expSal.ok) return { validationError: expSal.error, full_name: "", email: "" };

  const resumeRecord = await buildResumeBlobRecord({
    resumeUrl: body?.resume_url ?? null,
    resumeText: typeof body?.resume_text === "string" ? body.resume_text : null,
  });
  return {
    ...body,
    full_name: typeof body?.full_name === "string" ? body.full_name.trim() : "",
    email: typeof body?.email === "string" ? body.email.trim() : "",
    current_salary: curSal.value,
    expected_salary: expSal.value,
    ...resumeRecord,
  };
}

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("candidates.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    const location = (url.searchParams.get("location") ?? "").trim();
    const skills = (url.searchParams.get("skills") ?? "").trim();
    const company = (url.searchParams.get("company") ?? "").trim();
    const status = (url.searchParams.get("status") ?? "").trim(); // All | Active | Placed
    const scopeParam = (url.searchParams.get("scope_filter") ?? "").trim().toLowerCase(); // "" | "mine"
    const hasResumeParam = (url.searchParams.get("has_resume") ?? "").trim().toLowerCase();
    const hasPhoneParam = (url.searchParams.get("has_phone") ?? "").trim().toLowerCase();
    const unappliedParam = (url.searchParams.get("unapplied") ?? "").trim().toLowerCase();
    const addedDaysRaw = url.searchParams.get("added_days");
    const sortParam = (url.searchParams.get("sort") ?? "recent").trim().toLowerCase();
    const limitRaw = url.searchParams.get("limit");
    const offsetRaw = url.searchParams.get("offset");

    const SORT_SQL: Record<string, string> = {
      recent: "ORDER BY c.created_at DESC NULLS LAST, c.id DESC",
      oldest: "ORDER BY c.created_at ASC NULLS LAST, c.id ASC",
      name: "ORDER BY LOWER(COALESCE(NULLIF(TRIM(c.full_name), ''), SPLIT_PART(c.email, '@', 1))) ASC, c.id ASC",
      email: "ORDER BY LOWER(COALESCE(c.email, '')) ASC, c.id ASC",
      location: "ORDER BY LOWER(COALESCE(c.location, '')) ASC, c.id ASC",
      company: "ORDER BY LOWER(COALESCE(STRING_AGG(DISTINCT COALESCE(v.name, j.company), ', '), '')) ASC, c.id DESC",
    };
    const orderBySql = SORT_SQL[sortParam];
    if (!orderBySql) {
      return NextResponse.json(
        { error: `sort must be one of: ${Object.keys(SORT_SQL).join(", ")}` },
        { status: 400 }
      );
    }

    let limitValue: number | null = null;
    if (limitRaw != null && limitRaw !== "") {
      const n = Number(limitRaw);
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return NextResponse.json({ error: "limit must be an integer between 1 and 500" }, { status: 400 });
      }
      limitValue = n;
    }

    let offsetValue = 0;
    if (offsetRaw != null && offsetRaw !== "") {
      const n = Number(offsetRaw);
      if (!Number.isInteger(n) || n < 0) {
        return NextResponse.json({ error: "offset must be a non-negative integer" }, { status: 400 });
      }
      offsetValue = n;
    }

    const canManageRole =
      ["admin", "workspace_owner", "owner"].includes((auth.access.role || "").toLowerCase()) ||
      auth.access.permissions["candidates.manage"] === true;

    // Org-wide read for candidates.view (matching Pipeline) so recruiters spot existing profiles
    // and avoid creating duplicates; can_edit locks profiles outside candidateAccessPredicate.
    const where: string[] = ["$1::bigint IS NOT NULL"];
    const params: any[] = [auth.access.user_id];

    if (scopeParam === "mine") {
      where.push(candidateAccessPredicate("c", "$1"));
    }

    if (q.length > 0) {
      const keywords = q
        .split(/[\s,]+/g)
        .map((k) => k.trim())
        .filter(Boolean)
        .slice(0, 10);

      if (keywords.length > 0) {
        const keywordClauses = keywords.map((kw) => {
          params.push(`%${kw}%`);
          const idx = params.length;
          return `(
            COALESCE(NULLIF(TRIM(c.full_name), ''), SPLIT_PART(c.email, '@', 1)) ILIKE $${idx}
            OR COALESCE(c.email, '') ILIKE $${idx}
            OR COALESCE(c.phone, '') ILIKE $${idx}
            OR COALESCE(c.location, '') ILIKE $${idx}
            OR EXISTS (
              SELECT 1
              FROM unnest(string_to_array(COALESCE(c.skills, ''), ',')) AS s
              WHERE trim(s) ILIKE $${idx}
            )
            OR EXISTS (
              SELECT 1
              FROM applications aq
              JOIN jobs jq ON jq.id = aq.job_id
              LEFT JOIN vendors vq ON vq.id = jq.vendor_id
              WHERE aq.candidate_id = c.id
                AND (jq.title ILIKE $${idx} OR COALESCE(vq.name, jq.company, '') ILIKE $${idx})
            )
          )`;
        });
        where.push(`(${keywordClauses.join(" AND ")})`);
      }
    }

    if (location.length > 0) {
      params.push(`%${location}%`);
      where.push(`c.location ILIKE $${params.length}`);
    }
    if (skills.length > 0) {
      const skillTokens = skills
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
      for (const token of skillTokens) {
        params.push(`%${token}%`);
        where.push(
          `EXISTS (
            SELECT 1
            FROM unnest(string_to_array(COALESCE(c.skills, ''), ',')) AS s
            WHERE trim(s) ILIKE $${params.length}
          )`
        );
      }
    }
    if (company.length > 0) {
      params.push(`%${company}%`);
      where.push(
        `EXISTS (
          SELECT 1
          FROM applications a2
          JOIN jobs j2 ON j2.id = a2.job_id
          LEFT JOIN vendors v2 ON v2.id = j2.vendor_id
          WHERE a2.candidate_id = c.id
            AND COALESCE(v2.name, j2.company) ILIKE $${params.length}
        )`
      );
    }
    if (status === "Placed") {
      where.push(`EXISTS (SELECT 1 FROM applications a3 WHERE a3.candidate_id = c.id AND a3.stage = 'Selected')`);
    } else if (status === "Active") {
      where.push(`NOT EXISTS (SELECT 1 FROM applications a3 WHERE a3.candidate_id = c.id AND a3.stage = 'Selected')`);
    }
    if (hasResumeParam === "0" || hasResumeParam === "false") {
      where.push(`NULLIF(TRIM(COALESCE(c.resume_url, '')), '') IS NULL`);
    } else if (hasResumeParam === "1" || hasResumeParam === "true") {
      where.push(`NULLIF(TRIM(COALESCE(c.resume_url, '')), '') IS NOT NULL`);
    }
    if (hasPhoneParam === "0" || hasPhoneParam === "false") {
      where.push(`NULLIF(TRIM(COALESCE(c.phone, '')), '') IS NULL`);
    } else if (hasPhoneParam === "1" || hasPhoneParam === "true") {
      where.push(`NULLIF(TRIM(COALESCE(c.phone, '')), '') IS NOT NULL`);
    }
    if (unappliedParam === "1" || unappliedParam === "true") {
      where.push(`NOT EXISTS (SELECT 1 FROM applications au WHERE au.candidate_id = c.id)`);
    }
    if (addedDaysRaw != null && addedDaysRaw.trim() !== "") {
      const days = Number(addedDaysRaw);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        return NextResponse.json({ error: "added_days must be an integer between 1 and 365" }, { status: 400 });
      }
      params.push(days);
      where.push(`c.created_at >= NOW() - make_interval(days => $${params.length}::int)`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    let totalCount: number | null = null;
    if (limitValue !== null) {
      const countRes = await query(
        `SELECT COUNT(DISTINCT c.id)::int AS total FROM candidates c ${whereSql}`,
        params
      );
      totalCount = Number(countRes.rows[0]?.total ?? 0);
    }

    const listParams = [...params];
    let limitSql = "";
    if (limitValue !== null) {
      listParams.push(limitValue);
      const limitIdx = listParams.length;
      listParams.push(offsetValue);
      const offsetIdx = listParams.length;
      limitSql = `LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
    }

    const canEditExpr = canManageRole ? candidateAccessPredicate("c", "$1") : "FALSE";

    const result = await query(
      `
      SELECT
        c.id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), SPLIT_PART(c.email, '@', 1)) AS full_name,
        c.email,
        c.phone,
        c.created_at,
        c.linkedin_url,
        c.website_url,
        c.location,
        c.resume_url,
        c.skills,
        c.domain_tags,
        c.notice_period,
        c.current_salary,
        c.expected_salary,
        c.experience_summary,
        COALESCE(c.source, 'UI') AS source,
        ${canEditExpr} AS can_edit,
        STRING_AGG(DISTINCT v.name, ', ') AS applied_companies,
        STRING_AGG(DISTINCT j.title, ', ') AS applied_job_titles,
        STRING_AGG(DISTINCT COALESCE(v.name, j.company), ', ') AS applied_company_names,
        (
          SELECT a_latest.id
          FROM applications a_latest
          WHERE a_latest.candidate_id = c.id
          ORDER BY a_latest.updated_at DESC NULLS LAST, a_latest.id DESC
          LIMIT 1
        ) AS latest_application_id,
        (
          SELECT a_latest.stage
          FROM applications a_latest
          WHERE a_latest.candidate_id = c.id
          ORDER BY a_latest.updated_at DESC NULLS LAST, a_latest.id DESC
          LIMIT 1
        ) AS latest_stage,
        (
          SELECT j_latest.title
          FROM applications a_latest
          JOIN jobs j_latest ON j_latest.id = a_latest.job_id
          WHERE a_latest.candidate_id = c.id
          ORDER BY a_latest.updated_at DESC NULLS LAST, a_latest.id DESC
          LIMIT 1
        ) AS latest_job_title,
        CASE
          WHEN EXISTS (SELECT 1 FROM applications ax WHERE ax.candidate_id = c.id AND ax.stage = 'Selected')
            THEN 'Placed'
          ELSE 'Active'
        END AS status,
        CASE
          WHEN c.current_salary IS NOT NULL AND c.current_salary > 0 AND c.expected_salary IS NOT NULL
            THEN ((c.expected_salary - c.current_salary) / c.current_salary) * 100
          ELSE NULL
        END AS expected_percentage
      FROM candidates c
      LEFT JOIN applications a ON a.candidate_id = c.id
      LEFT JOIN jobs j ON j.id = a.job_id
      LEFT JOIN vendors v ON v.id = j.vendor_id
      ${whereSql}
      GROUP BY
        c.id, c.full_name, c.email, c.phone, c.created_at, c.linkedin_url, c.website_url, c.location, c.resume_url,
        c.skills, c.domain_tags, c.notice_period, c.current_salary, c.expected_salary, c.experience_summary, c.source
      ${orderBySql}
      ${limitSql}
      `,
      listParams
    );

    const rows = result.rows.map((r: any) => ({
      ...r,
      can_edit: canManageRole ? Boolean(r.can_edit) : false,
    }));

    const response = NextResponse.json(rows);
    if (totalCount !== null) response.headers.set("X-Total-Count", String(totalCount));
    return response;
  } catch (error) {
    console.error("Error fetching candidates", error);
    return NextResponse.json({ error: "Failed to fetch candidates" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await parseCandidatePayload(request);
    if (body.validationError) {
      return NextResponse.json({ error: body.validationError }, { status: 400 });
    }

    const {
      full_name,
      email,
      phone,
      linkedin_url,
      website_url,
      location,
      resume_url,
      resume_text,
      skills,
      current_salary,
      expected_salary,
      notice_period,
      experience_summary,
      source,
      resume_file_name,
      resume_file_type,
      resume_file_size,
      resume_blob,
    } = body;

    if (!full_name || !email) {
      return NextResponse.json({ error: "full_name and email are required" }, { status: 400 });
    }

    // Check workspace-wide duplicates first so no data is silently overwritten.
    const existingRes = await query(
      `
      SELECT id, full_name, email, phone, location,
             ${candidateAccessPredicate("candidates", "$2")} AS can_edit
      FROM candidates
      WHERE lower(trim(email)) = lower(trim($1))
      LIMIT 1
      `,
      [email, user.user_id]
    );
    if (existingRes.rowCount > 0) {
      const existing = existingRes.rows[0] as {
        id: number;
        full_name: string;
        email: string;
        phone: string | null;
        location: string | null;
        can_edit: boolean;
      };
      return NextResponse.json(
        {
          error: `A candidate with email ${email} already exists (${existing.full_name}). Open that profile instead of creating a duplicate.`,
          code: "DUPLICATE_CANDIDATE",
          candidate_id: Number(existing.id),
          existing: { ...existing, id: Number(existing.id), can_edit: Boolean(existing.can_edit) },
        },
        { status: 409 }
      );
    }

    const src =
      typeof source === "string" && source.trim().length > 0 ? source.trim().slice(0, 80) : "UI";

    const insert = await query(
      `
      INSERT INTO candidates (
        full_name, email, phone, linkedin_url, website_url, location, resume_url, skills,
        notice_period, current_salary, expected_salary, experience_summary, source, location_source,
        resume_text, resume_file_name, resume_file_type, resume_file_size, resume_blob,
        created_by_user_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
      ON CONFLICT (created_by_user_id, email) DO NOTHING
      RETURNING
        id, full_name, email, phone, created_at, linkedin_url, website_url, location, resume_url,
        skills, notice_period, current_salary, expected_salary, experience_summary, source, location_source
      `,
      [
        full_name,
        email,
        phone ?? null,
        linkedin_url ?? null,
        website_url ?? null,
        location ?? null,
        resume_url ?? null,
        typeof skills === "string" ? skills : null,
        typeof notice_period === "string" ? notice_period : null,
        current_salary ?? null,
        expected_salary ?? null,
        typeof experience_summary === "string" ? experience_summary : null,
        src,
        location ? "manual" : "parsed",
        typeof resume_text === "string" ? resume_text : null,
        resume_file_name ?? null,
        resume_file_type ?? null,
        resume_file_size ?? null,
        resume_blob ?? null,
        user.user_id,
      ]
    );

    if (insert.rowCount === 0) {
      const retryExisting = await query(
        `SELECT id, full_name, email FROM candidates WHERE created_by_user_id = $1 AND lower(trim(email)) = lower(trim($2)) LIMIT 1`,
        [user.user_id, email]
      );
      const existing = retryExisting.rows[0] as { id?: number; full_name?: string } | undefined;
      return NextResponse.json(
        {
          error: "A candidate with this email already exists. Open that profile and edit it instead.",
          code: "DUPLICATE_CANDIDATE",
          candidate_id: existing?.id != null ? Number(existing.id) : null,
          existing: existing ?? null,
        },
        { status: 409 }
      );
    }

    const row = insert.rows[0] as { id: number };
    void persistCandidateDerivedProfile(row.id).catch(() => {});
    void refreshResumeEmbeddingForCandidate(row.id, user.user_id).catch(() => {});
    return NextResponse.json({ ...insert.rows[0], can_edit: true }, { status: 201 });
  } catch (error: any) {
    console.error("Error creating candidate", error);
    if (error?.code === "23505") {
      return NextResponse.json(
        {
          error: "A candidate with this email already exists in your workspace. Open that profile and edit it instead.",
          code: "DUPLICATE_CANDIDATE",
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Failed to create candidate" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await parseCandidatePayload(request);
    if (body.validationError) {
      return NextResponse.json({ error: body.validationError }, { status: 400 });
    }

    const {
      id,
      full_name,
      email,
      phone,
      linkedin_url,
      website_url,
      location,
      resume_url,
      resume_text,
      skills,
      current_salary,
      expected_salary,
      notice_period,
      experience_summary,
      source,
      resume_file_name,
      resume_file_type,
      resume_file_size,
      resume_blob,
    } = body ?? {};

    const candidateId = parsePositiveInt(id);
    if (!candidateId) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    if (!full_name || !email) {
      return NextResponse.json({ error: "full_name and email are required" }, { status: 400 });
    }

    let updated;
    try {
      updated = await query(
        `
        UPDATE candidates
        SET
          full_name = $2,
          email = $3,
          phone = $4,
          linkedin_url = $5,
          website_url = $6,
          location = $7,
          location_source = CASE
            WHEN NULLIF(BTRIM(COALESCE($7::text, '')), '') IS NULL THEN 'parsed'
            ELSE 'manual'
          END,
          resume_url = $8,
          resume_text = COALESCE($9, resume_text),
          resume_file_name = COALESCE($10, resume_file_name),
          resume_file_type = COALESCE($11, resume_file_type),
          resume_file_size = COALESCE($12, resume_file_size),
          resume_blob = COALESCE($13, resume_blob),
          skills = $14,
          notice_period = $15,
          current_salary = $16,
          expected_salary = $17,
          experience_summary = COALESCE($18, experience_summary),
          source = COALESCE($19, source),
          updated_at = NOW()
        WHERE id = $1
          AND ${candidateAccessPredicate("candidates", "$20")}
        RETURNING
          id, full_name, email, phone, created_at, linkedin_url, website_url, location, resume_url,
          skills, current_salary, expected_salary, notice_period, experience_summary, source, location_source
        `,
        [
          candidateId,
          full_name,
          email,
          phone ?? null,
          linkedin_url ?? null,
          website_url ?? null,
          location ?? null,
          resume_url ?? null,
          typeof resume_text === "string" ? resume_text : null,
          resume_file_name ?? null,
          resume_file_type ?? null,
          resume_file_size ?? null,
          resume_blob ?? null,
          typeof skills === "string" ? skills : null,
          typeof notice_period === "string" ? notice_period : null,
          current_salary ?? null,
          expected_salary ?? null,
          typeof experience_summary === "string" ? experience_summary : null,
          typeof source === "string" && source.trim().length > 0 ? source.trim().slice(0, 80) : null,
          user.user_id,
        ]
      );
    } catch (error: any) {
      if (error?.code !== "42703") throw error;
      updated = await query(
        `
        UPDATE candidates
        SET
          full_name = $2,
          email = $3,
          phone = $4,
          linkedin_url = $5,
          website_url = $6,
          location = $7,
          location_source = CASE
            WHEN NULLIF(BTRIM(COALESCE($7::text, '')), '') IS NULL THEN 'parsed'
            ELSE 'manual'
          END,
          resume_url = $8,
          skills = $9,
          current_salary = $10,
          expected_salary = $11,
          updated_at = NOW()
        WHERE id = $1
          AND ${candidateAccessPredicate("candidates", "$12")}
        RETURNING
          id, full_name, email, phone, created_at, linkedin_url, website_url, location, resume_url,
          skills, current_salary, expected_salary, location_source
        `,
        [
          candidateId,
          full_name,
          email,
          phone ?? null,
          linkedin_url ?? null,
          website_url ?? null,
          location ?? null,
          resume_url ?? null,
          typeof skills === "string" ? skills : null,
          current_salary ?? null,
          expected_salary ?? null,
          user.user_id,
        ]
      );
    }

    if (updated.rowCount === 0) {
      return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    }

    void persistCandidateDerivedProfile(candidateId).catch(() => {});
    void refreshResumeEmbeddingForCandidate(candidateId, user.user_id).catch(() => {});

    return NextResponse.json({ ...updated.rows[0], can_edit: true });
  } catch (error: any) {
    if (error?.code === "23505") {
      return NextResponse.json(
        {
          error: "Another candidate with this email already exists.",
          code: "DUPLICATE_CANDIDATE",
        },
        { status: 409 }
      );
    }
    console.error("Error updating candidate", error);
    return NextResponse.json({ error: "Failed to update candidate" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const body = await request.json().catch(() => null);
    const candidateId = parsePositiveInt(body?.id);
    if (!candidateId) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    let linkedMeetings: Array<{
      id: number;
      interview_datetime: string | null;
      interview_attendee_emails: unknown;
      external_calendar_event_id: string | null;
      meet_link: string | null;
      candidate_full_name: string | null;
      candidate_email: string | null;
      job_title: string | null;
    }> = [];
    let deletedSummary: { full_name?: string | null; email?: string | null } = {};
    let deletedApplicationsCount = 0;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const allowed = await client.query(
        `
        SELECT c.id, c.full_name, c.email
        FROM candidates c
        WHERE c.id = $1
          AND ${candidateAccessPredicate("c", "$2")}
        LIMIT 1
        `,
        [candidateId, auth.access.user_id]
      );
      if (allowed.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
      }
      deletedSummary = allowed.rows[0] as typeof deletedSummary;

      await client.query("SAVEPOINT sp_del_meet_ctx");
      try {
        const meetRes = await client.query(
          `
          SELECT
            a.id,
            a.interview_datetime,
            a.interview_attendee_emails,
            a.external_calendar_event_id,
            a.meet_link,
            c.full_name AS candidate_full_name,
            c.email AS candidate_email,
            j.title AS job_title
          FROM applications a
          LEFT JOIN candidates c ON c.id = a.candidate_id
          LEFT JOIN jobs j ON j.id = a.job_id
          WHERE a.candidate_id = $1
            AND a.external_calendar_event_id IS NOT NULL
          `,
          [candidateId]
        );
        linkedMeetings = meetRes.rows as typeof linkedMeetings;
        await client.query("RELEASE SAVEPOINT sp_del_meet_ctx");
      } catch {
        await client.query("ROLLBACK TO SAVEPOINT sp_del_meet_ctx");
        linkedMeetings = [];
      }

      const delApps = await client.query(`DELETE FROM applications WHERE candidate_id = $1`, [candidateId]);
      deletedApplicationsCount = delApps.rowCount ?? 0;

      await client.query(`DELETE FROM candidates WHERE id = $1`, [candidateId]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    let cancelledEvents = 0;
    for (const meeting of linkedMeetings) {
      if (!meeting.external_calendar_event_id) continue;
      try {
        const res = await syncInterviewMeeting({
          action: "cancel",
          applicationId: Number(meeting.id),
          title: meeting.job_title || "Interview",
          candidateName: meeting.candidate_full_name || "Candidate",
          candidateEmail: meeting.candidate_email || null,
          interviewDatetime: meeting.interview_datetime,
          internalAttendeeEmails: parseInterviewAttendeeEmails(meeting.interview_attendee_emails),
          existingEventId: meeting.external_calendar_event_id,
          existingMeetLink: meeting.meet_link,
        });
        if (res.status === "calendar_event_cancelled") cancelledEvents += 1;
      } catch (err) {
        console.error("DELETE /api/candidates cancel calendar event failed", err);
      }
    }

    await writeAuditLog({
      actorUserId: Number(auth.access.user_id),
      action: "candidate.deleted",
      metadata: {
        candidate_id: candidateId,
        deleted_applications_count: deletedApplicationsCount,
        cancelled_calendar_events: cancelledEvents,
        candidate_label: deletedSummary.full_name || deletedSummary.email || null,
      },
    });

    return NextResponse.json({
      ok: true,
      id: candidateId,
      cancelled_calendar_events: cancelledEvents,
    });
  } catch (error) {
    console.error("Error deleting candidate", error);
    return NextResponse.json({ error: "Failed to delete candidate" }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobAccessPredicate } from "@/lib/dataScope";
import { parseResumeBuffer } from "@/lib/resumeParser";
import { buildResumeBlobRecord } from "@/lib/resumeStorage";
import { persistCandidateDerivedProfile } from "@/lib/candidateDerivedProfileDb";
import { refreshResumeEmbeddingForCandidate } from "@/lib/candidates/refreshResumeEmbedding";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { validateResumeFile } from "@/lib/candidates/piiRedaction";
import { recordStageTransition } from "@/lib/recruitmentIntelligence/stageHistory";

export const runtime = "nodejs";

type ImportItemResult = {
  file_name: string;
  ok: boolean;
  skipped?: boolean;
  candidate_id?: number;
  duplicate_candidate_id?: number;
  full_name?: string | null;
  email?: string | null;
  reason?: string;
};

type ImportRowInput = {
  row_index?: number;
  file_name?: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  linkedin_url?: string | null;
  location?: string | null;
  skills?: string | null;
  resume_url?: string | null;
};

type ImportOptions = {
  create_application?: boolean;
  job_id?: number | null;
  /** Default false: skip duplicates. When true, only fill blank/null fields on editable matches. */
  update_existing?: boolean;
};

async function insertOrFillBlanksCandidate(
  userId: number,
  fileName: string,
  row: {
    full_name: string;
    email: string;
    phone?: string | null;
    linkedin_url?: string | null;
    location?: string | null;
    location_source?: "parsed" | "manual";
    skills?: string | null;
    resume_url?: string | null;
    resume_text?: string | null;
    resume_file_name?: string | null;
    resume_file_type?: string | null;
    resume_file_size?: number | null;
    resume_blob?: Buffer | null;
  },
  updateExisting: boolean
): Promise<ImportItemResult & { touched?: boolean }> {
  const existingRes = await query(
    `
    SELECT id, full_name, email,
           ${candidateAccessPredicate("candidates", "$2")} AS can_edit
    FROM candidates
    WHERE lower(trim(email)) = lower(trim($1))
    LIMIT 1
    `,
    [row.email, userId]
  );

  if (existingRes.rowCount > 0) {
    const existing = existingRes.rows[0] as { id: number; full_name: string; email: string; can_edit: boolean };
    if (!updateExisting) {
      return {
        file_name: fileName,
        ok: false,
        skipped: true,
        duplicate_candidate_id: Number(existing.id),
        full_name: existing.full_name,
        email: existing.email,
        reason: "Skipped — candidate already exists",
      };
    }
    if (!existing.can_edit) {
      return {
        file_name: fileName,
        ok: false,
        skipped: true,
        duplicate_candidate_id: Number(existing.id),
        full_name: existing.full_name,
        email: existing.email,
        reason: "Skipped — existing candidate is owned by another recruiter",
      };
    }

    // Fill blank/null fields only so no existing candidate data is ever overwritten.
    await query(
      `
      UPDATE candidates
      SET
        full_name = COALESCE(NULLIF(TRIM(full_name), ''), $2),
        phone = COALESCE(NULLIF(TRIM(phone), ''), $3),
        linkedin_url = COALESCE(NULLIF(TRIM(linkedin_url), ''), $4),
        location = CASE
          WHEN location_source = 'manual' AND NULLIF(TRIM(COALESCE(location, '')), '') IS NOT NULL THEN location
          ELSE COALESCE(NULLIF(TRIM(location), ''), $5)
        END,
        skills = COALESCE(NULLIF(TRIM(skills), ''), $6),
        resume_url = COALESCE(NULLIF(TRIM(resume_url), ''), $7),
        resume_text = COALESCE(NULLIF(TRIM(resume_text), ''), $8),
        resume_file_name = COALESCE(resume_file_name, $9),
        resume_file_type = COALESCE(resume_file_type, $10),
        resume_file_size = COALESCE(resume_file_size, $11),
        resume_blob = COALESCE(resume_blob, $12),
        updated_at = NOW()
      WHERE id = $1
      `,
      [
        existing.id,
        row.full_name,
        row.phone ?? null,
        row.linkedin_url ?? null,
        row.location ?? null,
        row.skills ?? null,
        row.resume_url ?? null,
        row.resume_text ?? null,
        row.resume_file_name ?? null,
        row.resume_file_type ?? null,
        row.resume_file_size ?? null,
        row.resume_blob ?? null,
      ]
    );
    return {
      file_name: fileName,
      ok: true,
      touched: true,
      candidate_id: Number(existing.id),
      full_name: existing.full_name,
      email: existing.email,
      reason: "Updated blank fields on existing candidate",
    };
  }

  const insert = await query(
    `
    INSERT INTO candidates (
      full_name, email, phone, linkedin_url, location, location_source, resume_url, resume_text,
      resume_file_name, resume_file_type, resume_file_size, resume_blob, skills, source, created_by_user_id
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'Bulk',$14)
    ON CONFLICT (created_by_user_id, email) DO NOTHING
    RETURNING id, full_name, email
    `,
    [
      row.full_name,
      row.email,
      row.phone ?? null,
      row.linkedin_url ?? null,
      row.location ?? null,
      row.location ? row.location_source ?? "parsed" : "parsed",
      row.resume_url ?? null,
      row.resume_text ?? null,
      row.resume_file_name ?? null,
      row.resume_file_type ?? null,
      row.resume_file_size ?? null,
      row.resume_blob ?? null,
      row.skills ?? null,
      userId,
    ]
  );

  if (insert.rowCount === 0) {
    return {
      file_name: fileName,
      ok: false,
      skipped: true,
      reason: "Skipped — candidate already exists",
    };
  }

  const created = insert.rows[0] as { id: number; full_name: string; email: string };
  return {
    file_name: fileName,
    ok: true,
    touched: true,
    candidate_id: Number(created.id),
    full_name: created.full_name,
    email: created.email,
  };
}

async function ensureAppliedApplication(userId: number, candidateId: number, jobId: number) {
  const ins = await query(
    `
    INSERT INTO applications (
      candidate_id, job_id, stage, status, updated_at, created_by_user_id,
      assigned_recruiter_user_id, source,
      current_interview_round_id, current_interview_round_order, interview_round_status
    )
    VALUES ($1, $2, 'Applied', 'Applied', NOW(), $3, $3, 'bulk_import', NULL, NULL, 'not_started')
    ON CONFLICT (candidate_id, job_id) DO NOTHING
    RETURNING id
    `,
    [candidateId, jobId, userId]
  );
  if (ins.rowCount > 0) {
    await recordStageTransition({
      applicationId: Number(ins.rows[0].id),
      fromStage: null,
      toStage: "Applied",
      changedByUserId: userId,
      source: "bulk_import",
    });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const results: ImportItemResult[] = [];
    let imported = 0;
    let skipped = 0;

    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as { rows?: ImportRowInput[]; options?: ImportOptions } | null;
      const rows = Array.isArray(body?.rows) ? body!.rows : [];
      const options = body?.options || {};
      const createApplication = Boolean(options.create_application);
      const updateExisting = Boolean(options.update_existing);
      const jobId = Number(options.job_id);
      if (createApplication) {
        const pipelineAuth = await requirePermission("pipeline.manage");
        if (!pipelineAuth.ok) {
          return NextResponse.json({ error: "pipeline.manage permission required for auto-application." }, { status: pipelineAuth.status });
        }
        if (!Number.isFinite(jobId) || jobId <= 0) {
          return NextResponse.json({ error: "Valid job_id is required when create_application is enabled." }, { status: 400 });
        }
        const jobScope = await query(
          `SELECT j.id FROM jobs j WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")} LIMIT 1`,
          [jobId, user.user_id]
        );
        if (jobScope.rowCount === 0) {
          return NextResponse.json({ error: "Job not found or access denied." }, { status: 404 });
        }
      }
      if (rows.length === 0) return NextResponse.json({ error: "rows[] is required for JSON import." }, { status: 400 });
      if (rows.length > 50) return NextResponse.json({ error: "Maximum 50 rows per batch." }, { status: 400 });

      for (const item of rows) {
        const file_name = item.file_name || "resume";
        const email = (item.email || "").trim();
        const full_name = (item.full_name || "").trim();
        if (!email || !full_name) {
          results.push({ file_name, ok: false, reason: "full_name and email are required" });
          continue;
        }
        try {
          const resumeRecord = await buildResumeBlobRecord({ resumeUrl: item.resume_url || null, resumeText: null });
          const done = await insertOrFillBlanksCandidate(
            user.user_id,
            file_name,
            {
              full_name,
              email,
              phone: item.phone || null,
              linkedin_url: item.linkedin_url || null,
              location: item.location || null,
              location_source: item.location ? "manual" : "parsed",
              skills: item.skills || null,
              ...resumeRecord,
            },
            updateExisting
          );
          if (done.ok && done.candidate_id) {
            imported += 1;
            if (done.touched) {
              void persistCandidateDerivedProfile(done.candidate_id).catch(() => {});
              void refreshResumeEmbeddingForCandidate(done.candidate_id, user.user_id).catch(() => {});
            }
            if (createApplication) await ensureAppliedApplication(user.user_id, done.candidate_id, jobId);
          } else if (done.skipped) {
            skipped += 1;
          }
          results.push(done);
        } catch (e: any) {
          results.push({
            file_name,
            ok: false,
            reason: e?.code === "23505" ? "Candidate with this email already exists." : e?.message || "Failed to import this row",
          });
        }
      }
    } else if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const files = form.getAll("files").filter((x): x is File => x instanceof File);
      if (files.length > 50) return NextResponse.json({ error: "Maximum 50 resumes per batch." }, { status: 400 });
      const manifestRaw = form.get("manifest");
      let manifest: { rows?: ImportRowInput[]; options?: ImportOptions } = {};
      if (typeof manifestRaw === "string") {
        try {
          manifest = (JSON.parse(manifestRaw) as { rows?: ImportRowInput[]; options?: ImportOptions }) || {};
        } catch {
          return NextResponse.json({ error: "Malformed JSON manifest." }, { status: 400 });
        }
      }
      const rows = Array.isArray(manifest.rows) ? manifest.rows : [];
      const options = manifest.options || {};
      const createApplication = Boolean(options.create_application);
      const updateExisting = Boolean(options.update_existing);
      const jobId = Number(options.job_id);
      if (createApplication) {
        const pipelineAuth = await requirePermission("pipeline.manage");
        if (!pipelineAuth.ok) {
          return NextResponse.json({ error: "pipeline.manage permission required for auto-application." }, { status: pipelineAuth.status });
        }
        if (!Number.isFinite(jobId) || jobId <= 0) {
          return NextResponse.json({ error: "Valid job_id is required when create_application is enabled." }, { status: 400 });
        }
      }

      const rowByIndex = new Map<number, ImportRowInput>();
      const rowByFileName = new Map<string, ImportRowInput>();
      for (let idx = 0; idx < rows.length; idx += 1) {
        const row = rows[idx];
        const keyIndex = typeof row.row_index === "number" && Number.isInteger(row.row_index) ? row.row_index : idx;
        rowByIndex.set(keyIndex, row);
        const keyName = (row.file_name || "").trim();
        if (keyName && !rowByFileName.has(keyName)) rowByFileName.set(keyName, row);
      }

      if (files.length === 0 && rows.length === 0) {
        return NextResponse.json({ error: "No resumes provided for import." }, { status: 400 });
      }

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const file_name = file.name || `resume-${i + 1}`;
        const fileCheck = validateResumeFile(file);
        if (!fileCheck.ok) {
          results.push({ file_name, ok: false, reason: fileCheck.error });
          continue;
        }
        try {
          const bytes = Buffer.from(await file.arrayBuffer());
          const parsed = await parseResumeBuffer(file_name, bytes);
          const override = rowByIndex.get(i) ?? rowByFileName.get(file_name) ?? {};
          const finalEmail = (override.email || "").trim() || parsed.email;
          const finalName =
            (override.full_name || "").trim() ||
            parsed.full_name ||
            (finalEmail ? finalEmail.split("@")[0] : "") ||
            "Unknown Candidate";
          const resumeRecord = await buildResumeBlobRecord({
            resumeUrl: parsed.resume_url ?? null,
            resumeText: parsed.resume_text ?? null,
            fileName: file_name,
            fileType: file.type || null,
            fileBytes: bytes,
          });

          if (!finalEmail) {
            results.push({
              file_name,
              ok: false,
              reason: "Email not detected from resume. Please enter an email or import manually.",
            });
            continue;
          }

          const done = await insertOrFillBlanksCandidate(
            user.user_id,
            file_name,
            {
              full_name: finalName,
              email: finalEmail,
              phone: override.phone || parsed.phone || null,
              linkedin_url: override.linkedin_url || parsed.linkedin_url || null,
              location: override.location || parsed.location || null,
              location_source: override.location ? "manual" : "parsed",
              skills: override.skills || parsed.skills || null,
              ...resumeRecord,
            },
            updateExisting
          );
          if (done.ok && done.candidate_id) {
            imported += 1;
            if (done.touched) {
              void persistCandidateDerivedProfile(done.candidate_id).catch(() => {});
              void refreshResumeEmbeddingForCandidate(done.candidate_id, user.user_id).catch(() => {});
            }
            if (createApplication) await ensureAppliedApplication(user.user_id, done.candidate_id, jobId);
          } else if (done.skipped) {
            skipped += 1;
          }
          results.push(done);
        } catch (e: any) {
          results.push({
            file_name,
            ok: false,
            reason: e?.code === "23505" ? "Candidate with this email already exists." : e?.message || "Failed to parse/import this resume",
          });
        }
      }
    } else {
      return NextResponse.json({ error: "Unsupported import content type" }, { status: 400 });
    }

    return NextResponse.json({
      total: results.length,
      imported,
      skipped,
      failed: results.length - imported - skipped,
      results,
    });
  } catch (error) {
    console.error("Bulk candidate import failed", error);
    return NextResponse.json({ error: "Failed to import resumes" }, { status: 500 });
  }
}

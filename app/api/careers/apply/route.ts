import { NextResponse } from "next/server";
import path from "path";
import { pool, query } from "@/lib/db";
import {
  getCareersPublisherUserId,
  normalizeEmail,
  normalizePhoneDigits,
  isValidEmail,
  CAREERS_APPLICATION_SOURCE,
} from "@/lib/careersPublisher";
import { sendCareersApplicationConfirmation } from "@/lib/careersConfirmationEmail";
import { extractPlainTextFromResumeBuffer } from "@/lib/resumeParser";
import { refreshResumeEmbeddingForCandidate } from "@/lib/candidates/refreshResumeEmbedding";
import { getPublicCareersJob } from "@/lib/careersPublicJob";
import { buildResumeBlobRecord } from "@/lib/resumeStorage";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { writeAuditLog } from "@/lib/auditLog";
import { normalizePhoneToE164 } from "@/lib/whatsapp/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FORM_BYTES = 6 * 1024 * 1024;
const MAX_SALARY = 1_000_000_000;
const ALLOWED_EXT = new Set([".pdf", ".doc", ".docx"]);

function matchesResumeMagicBytes(ext: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (ext === ".pdf") {
    return buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (ext === ".docx") {
    // ZIP local file header: PK\x03\x04
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  }
  if (ext === ".doc") {
    // OLE Compound File Binary header: D0 CF 11 E0 A1 B1 1A E1
    return (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1
    );
  }
  return false;
}

function parseOptionalSalary(raw: FormDataEntryValue | null): { ok: true; value: number | null } | { ok: false } {
  if (raw == null) return { ok: true, value: null };
  const s = String(raw).replace(/,/g, "").trim();
  if (!s) return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > MAX_SALARY) {
    return { ok: false };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
}

export async function POST(request: Request) {
  const publisherId = getCareersPublisherUserId();
  if (publisherId == null) {
    return NextResponse.json({ error: "Careers portal is not configured" }, { status: 503, headers: NO_STORE });
  }

  const ip = getClientIp(request);
  const limit = checkSlidingRateLimit(`careers:apply:${ip}`, 10, 10 * 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many applications submitted recently. Please try again later." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSec) } }
    );
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_FORM_BYTES) {
    return NextResponse.json({ error: "Uploaded application exceeds the 5MB resume limit." }, { status: 413, headers: NO_STORE });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid form data" }, { status: 400, headers: NO_STORE });
  }

  // Honeypot — pretend success for bots
  const trap = String(form.get("company_site") || "").trim();
  if (trap.length > 0) {
    return NextResponse.json({ ok: true, received: true }, { headers: NO_STORE });
  }

  const jobId = parsePositiveInt(form.get("job_id"));
  if (!jobId) {
    return NextResponse.json({ error: "Invalid job" }, { status: 400, headers: NO_STORE });
  }

  const publicJob = await getPublicCareersJob(jobId);
  if (!publicJob.configured || !publicJob.job) {
    return NextResponse.json({ error: "Job is no longer available" }, { status: 404, headers: NO_STORE });
  }
  const owningUserId = Number(publicJob.job.created_by_user_id || getCareersPublisherUserId() || 0);
  if (!Number.isInteger(owningUserId) || owningUserId <= 0) {
    return NextResponse.json({ error: "Job owner is not configured" }, { status: 400, headers: NO_STORE });
  }

  const consent = String(form.get("consent") || "");
  const whatsappOptInRaw = String(form.get("whatsapp_opt_in") || "");
  const whatsappOptIn = whatsappOptInRaw === "true" || whatsappOptInRaw === "on" || whatsappOptInRaw === "1";
  if (consent !== "true" && consent !== "on" && consent !== "1") {
    return NextResponse.json({ error: "Please accept data processing to apply" }, { status: 400, headers: NO_STORE });
  }

  const fullName = String(form.get("full_name") || "").trim();
  const email = normalizeEmail(String(form.get("email") || ""));
  const phoneRaw = String(form.get("phone") || "").trim();
  const experienceSummary = String(form.get("experience") || "").trim();
  const noticePeriod = String(form.get("notice_period") || "").trim();
  const location = String(form.get("location") || "").trim();
  const currentSalaryRes = parseOptionalSalary(form.get("current_salary"));
  const expectedSalaryRes = parseOptionalSalary(form.get("expected_salary"));
  const roleTitleCheck = String(form.get("role_title") || "").trim();

  if (!fullName || !email || !phoneRaw || !experienceSummary || !noticePeriod || !location) {
    return NextResponse.json({ error: "Please fill all required fields" }, { status: 400, headers: NO_STORE });
  }
  if (fullName.length > 200 || email.length > 254 || phoneRaw.length > 40 || noticePeriod.length > 100 || location.length > 200) {
    return NextResponse.json({ error: "One or more fields exceed the allowed length." }, { status: 400, headers: NO_STORE });
  }
  if (experienceSummary.length < 20 || experienceSummary.length > 5000) {
    return NextResponse.json(
      { error: "Please provide a fuller experience summary (20 to 5,000 characters)." },
      { status: 400, headers: NO_STORE }
    );
  }
  if (!currentSalaryRes.ok || !expectedSalaryRes.ok) {
    return NextResponse.json(
      { error: "Salary fields must be non-negative numbers without currency symbols." },
      { status: 400, headers: NO_STORE }
    );
  }
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400, headers: NO_STORE });
  }
  const phoneDigits = normalizePhoneDigits(phoneRaw);
  if (phoneDigits.length < 8 || phoneDigits.length > 15) {
    return NextResponse.json({ error: "Please enter a valid phone number" }, { status: 400, headers: NO_STORE });
  }

  const resume = form.get("resume");
  if (!resume || typeof resume === "string") {
    return NextResponse.json({ error: "Resume file is required" }, { status: 400, headers: NO_STORE });
  }
  const file = resume as File;
  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Resume must be under 5MB" }, { status: 400, headers: NO_STORE });
  }
  const origName = typeof file.name === "string" ? path.basename(file.name).slice(0, 180) : "resume.pdf";
  const ext = path.extname(origName).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    return NextResponse.json({ error: "Resume must be PDF, DOC, or DOCX" }, { status: 400, headers: NO_STORE });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.byteLength <= 0 || buf.byteLength > MAX_BYTES) {
    return NextResponse.json({ error: "Resume must be under 5MB" }, { status: 400, headers: NO_STORE });
  }
  if (!matchesResumeMagicBytes(ext, buf)) {
    return NextResponse.json(
      { error: "Uploaded file content does not match a valid PDF, DOC, or DOCX document." },
      { status: 400, headers: NO_STORE }
    );
  }

  // Store public-uploaded resumes exclusively in DB resume_blob (no unauthenticated public/uploads files).
  const resumeRecord = await buildResumeBlobRecord({
    resumeUrl: null,
    resumeText: null,
    fileName: origName,
    fileType: file.type || null,
    fileBytes: buf,
  });

  let resumeTextDb: string | null = null;
  try {
    const plain = await extractPlainTextFromResumeBuffer(origName, buf);
    if (plain.trim().length >= 30) resumeTextDb = plain.slice(0, 500_000);
  } catch {
    resumeTextDb = null;
  }

  const client = await pool.connect();
  let applicationId: number;
  let candidateId: number;
  let isNewCandidate = false;
  let jobTitle = "";
  let companyName = "";

  try {
    await client.query("BEGIN");

    const jobRes = await client.query(
      `
      SELECT id, title, company, status, open_positions, created_by_user_id
      FROM jobs
      WHERE id = $1 AND created_by_user_id = $2
      LIMIT 1
      `,
      [jobId, owningUserId]
    );
    if (jobRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job is no longer available" }, { status: 404, headers: NO_STORE });
    }
    const job = jobRes.rows[0] as {
      title: string;
      company: string;
      status: string;
      open_positions: number;
    };
    jobTitle = String(job.title || "");
    companyName = String(job.company || "AASTHIX");
    const st = String(job.status || "").toLowerCase();
    if (!st.includes("open") || !job.open_positions || Number(job.open_positions) <= 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This job is not accepting applications" }, { status: 400, headers: NO_STORE });
    }

    if (roleTitleCheck && jobTitle && roleTitleCheck !== jobTitle) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job mismatch — refresh the page and try again" }, { status: 400, headers: NO_STORE });
    }

    const byEmail = await client.query(
      `SELECT id FROM candidates WHERE created_by_user_id = $1 AND lower(trim(email)) = $2 LIMIT 1`,
      [owningUserId, email]
    );
    const byPhone = await client.query(
      `
      SELECT id FROM candidates
      WHERE created_by_user_id = $1
        AND regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = $2
        AND length($2) >= 8
      LIMIT 1
      `,
      [owningUserId, phoneDigits]
    );

    const rowE = byEmail.rows[0] as { id: number } | undefined;
    const rowP = byPhone.rows[0] as { id: number } | undefined;
    if (rowE && rowP && rowE.id !== rowP.id) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error:
            "This phone number is already associated with a different profile. Use the email you applied with before, or contact recruiting.",
        },
        { status: 409, headers: NO_STORE }
      );
    }

    if (rowE || rowP) {
      // Security: never let unauthenticated public submissions overwrite an existing candidate's profile or resume.
      candidateId = Number((rowE || rowP)!.id);
    } else {
      isNewCandidate = true;
      const ins = await client.query(
        `
        INSERT INTO candidates (
          full_name, email, phone, linkedin_url, website_url, location, location_source, resume_url, resume_text,
          resume_file_name, resume_file_type, resume_file_size, resume_blob, skills,
          notice_period, current_salary, expected_salary, experience_summary, source, created_by_user_id
        )
        VALUES ($1, $2, $3, NULL, NULL, $4, 'manual', NULL, $5, $6, $7, $8, $9, NULL, $10, $11, $12, $13, $14, $15)
        RETURNING id
        `,
        [
          fullName,
          email,
          phoneRaw,
          location,
          resumeTextDb,
          resumeRecord.resume_file_name,
          resumeRecord.resume_file_type,
          resumeRecord.resume_file_size,
          resumeRecord.resume_blob,
          noticePeriod,
          currentSalaryRes.value,
          expectedSalaryRes.value,
          experienceSummary,
          CAREERS_APPLICATION_SOURCE,
          owningUserId,
        ]
      );
      candidateId = Number(ins.rows[0].id);
    }

    if (whatsappOptIn) {
      await client.query("SAVEPOINT sp_wa_optin");
      try {
        await client.query(
          `UPDATE candidates
           SET whatsapp_opt_in = TRUE,
               whatsapp_opt_in_at = COALESCE(whatsapp_opt_in_at, NOW()),
               whatsapp_opt_in_source = 'careers_form',
               whatsapp_opted_out_at = NULL,
               whatsapp_e164 = COALESCE(whatsapp_e164, $2)
           WHERE id = $1`,
          [candidateId, normalizePhoneToE164(phoneRaw)]
        );
        await client.query("RELEASE SAVEPOINT sp_wa_optin");
      } catch {
        // Safe before migration 0140 is applied
        await client.query("ROLLBACK TO SAVEPOINT sp_wa_optin");
        await client.query("RELEASE SAVEPOINT sp_wa_optin");
      }
    }

    const dup = await client.query(
      `SELECT id FROM applications WHERE candidate_id = $1 AND job_id = $2 LIMIT 1`,
      [candidateId, jobId]
    );
    if (dup.rowCount && dup.rowCount > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "You have already applied for this role." },
        { status: 409, headers: NO_STORE }
      );
    }

    const appIns = await client.query(
      `
      INSERT INTO applications (
        candidate_id,
        job_id,
        stage,
        status,
        updated_at,
        created_by_user_id,
        source,
        current_interview_round_id,
        current_interview_round_order,
        interview_round_status
      )
      VALUES ($1, $2, 'Applied', 'Applied', NOW(), $3, $4, NULL, NULL, 'not_started')
      RETURNING id
      `,
      [candidateId, jobId, owningUserId, CAREERS_APPLICATION_SOURCE]
    );
    applicationId = Number(appIns.rows[0].id);

    const alertMessage = isNewCandidate
      ? `New candidate applied for ${jobTitle}`
      : `Existing candidate re-applied for ${jobTitle} via Careers Page (profile preserved; review submitted details)`;
    const alertAudience = await client.query(
      `SELECT DISTINCT id FROM users WHERE id = $1 OR role = 'admin'`,
      [owningUserId]
    );
    const alertUserIds = (alertAudience.rows as Array<{ id: number }>)
      .map((row) => Number(row.id))
      .filter((id) => Number.isFinite(id) && id > 0);
    for (const alertUserId of alertUserIds) {
      await client.query(
        `
        INSERT INTO alerts (user_id, application_id, type, message, status, expires_at)
        VALUES ($1, $2, $3, $4, 'unread', NOW() + INTERVAL '30 days')
        ON CONFLICT (user_id, application_id, type)
        DO UPDATE SET
          message = EXCLUDED.message,
          expires_at = EXCLUDED.expires_at,
          status = 'unread'
        `,
        [alertUserId, applicationId, "careers_apply", alertMessage]
      );
    }

    await client.query("COMMIT");

    if (isNewCandidate) {
      void refreshResumeEmbeddingForCandidate(candidateId, owningUserId).catch(() => {});
    }
  } catch (e: unknown) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    console.error("careers apply", e);
    if ((e as { code?: string })?.code === "23505") {
      return NextResponse.json(
        {
          error:
            "A profile with this email or phone already exists. If you already applied, check your inbox or contact recruiting.",
        },
        { status: 409, headers: NO_STORE }
      );
    }
    return NextResponse.json(
      { error: "Could not submit application. Please try again later." },
      { status: 500, headers: NO_STORE }
    );
  } finally {
    client.release();
  }

  await writeAuditLog({
    actorUserId: null,
    action: "careers.application_submitted",
    metadata: {
      job_id: jobId,
      application_id: applicationId,
      candidate_id: candidateId,
      new_candidate: isNewCandidate,
    },
  }).catch(() => undefined);

  const sessionId = String(form.get("session_id") || "").trim().slice(0, 128) || null;
  void query(
    `
    INSERT INTO careers_funnel_events (publisher_user_id, job_id, event_type, session_id, meta)
    VALUES ($1, $2, 'submit_success', $3, '{}'::jsonb)
    `,
    [owningUserId, jobId, sessionId]
  ).catch(() => {});

  void sendCareersApplicationConfirmation({
    to: email,
    candidateName: fullName,
    jobTitle,
    companyName,
  }).catch(() => {});

  return NextResponse.json(
    {
      ok: true,
      application_id: applicationId,
      job_title: jobTitle,
    },
    { headers: NO_STORE }
  );
}

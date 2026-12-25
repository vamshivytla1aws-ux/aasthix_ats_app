import { randomUUID } from "crypto";
import { pool, query } from "@/lib/db";
import { generateScreeningQuestions, SCREENING_GEN_MODEL } from "@/lib/screeningAi";
import { logScreeningAudit } from "@/lib/screeningAudit";
import { sendEmailMessage } from "@/lib/sendEmail";
import { buildCandidateEmailTemplate } from "@/lib/candidateEmailTemplate";
import { ATS_TIMEZONE, ATS_TIMEZONE_LABEL } from "@/lib/timezones";

function formatDeadline(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return `${new Intl.DateTimeFormat("en-IN", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ATS_TIMEZONE,
    }).format(d)} ${ATS_TIMEZONE_LABEL}`;
  } catch {
    return d.toLocaleString();
  }
}

async function sendScreeningEmail(input: {
  to: string;
  candidateName: string;
  jobTitle: string;
  testUrl: string;
  deadlineIso: string;
}) {
  const deadlineLabel = formatDeadline(input.deadlineIso);
  const subject = `Screening Test: ${input.jobTitle || "Job Role"}`;
  const { html, text } = buildCandidateEmailTemplate({
    candidateName: input.candidateName,
    paragraphs: [
      `Please complete the screening test for the role ${input.jobTitle || "N/A"}.`,
      `Deadline: ${deadlineLabel} (valid for 4 hours, one-time submission).`,
    ],
    job: {
      title: input.jobTitle || "N/A",
    },
    cta: {
      label: "Start Screening Test",
      url: input.testUrl,
    },
  });
  const result = await sendEmailMessage({
    to: [input.to],
    subject,
    html,
    text,
  });
  return result.sent;
}

export async function createAndSendScreeningTest(input: {
  applicationId: number;
  userId: number;
  origin: string;
  reason: "auto" | "manual_resend";
  sendEmail?: boolean;
}) {
  // 1) Read application metadata OUTSIDE the DB transaction so OpenAI calls never hold locks.
  const preRes = await query(
    `
    SELECT
      a.id AS application_id,
      a.stage,
      a.candidate_id,
      a.job_id,
      c.full_name AS candidate_name,
      c.email AS candidate_email,
      j.title AS job_title,
      j.description AS job_description
    FROM applications a
    JOIN candidates c ON c.id = a.candidate_id
    JOIN jobs j ON j.id = a.job_id
    WHERE a.id = $1
    LIMIT 1
    `,
    [input.applicationId],
  );
  if (preRes.rowCount === 0) {
    throw new Error("Application not found");
  }
  const preApp = preRes.rows[0] as {
    application_id: number;
    stage: string;
    candidate_id: number;
    job_id: number;
    candidate_name: string | null;
    candidate_email: string | null;
    job_title: string | null;
    job_description: string | null;
  };
  if (input.reason === "auto" && preApp.stage !== "Screening") {
    throw new Error("Application is not in Screening stage");
  }

  // Generate questions BEFORE acquiring the advisory lock / DB transaction.
  const questions = await generateScreeningQuestions({
    jobTitle: preApp.job_title || "",
    jobDescription: preApp.job_description || "",
    skillsCsv: "",
    minCount: 5,
    maxCount: 8,
  });

  const client = await pool.connect();
  let testId = 0;
  let expiresAt = "";
  let token = "";
  let candidateEmail: string | null = preApp.candidate_email;
  let candidateName = preApp.candidate_name || "Candidate";
  let jobTitle = preApp.job_title || "Job Role";
  let candidateId = preApp.candidate_id;
  let committed = false;

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [BigInt(input.applicationId)]);

    const appCheck = await client.query(
      `SELECT a.id AS application_id, a.stage, a.candidate_id, a.job_id,
              c.full_name AS candidate_name, c.email AS candidate_email, j.title AS job_title
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1
       LIMIT 1`,
      [input.applicationId],
    );
    if (appCheck.rowCount === 0) {
      throw new Error("Application not found");
    }
    const app = appCheck.rows[0] as {
      application_id: number;
      stage: string;
      candidate_id: number;
      job_id: number;
      candidate_name: string | null;
      candidate_email: string | null;
      job_title: string | null;
    };
    if (input.reason === "auto" && app.stage !== "Screening") {
      throw new Error("Application is not in Screening stage");
    }

    candidateEmail = app.candidate_email;
    candidateName = app.candidate_name || "Candidate";
    jobTitle = app.job_title || "Job Role";
    candidateId = app.candidate_id;

    await client.query(
      `
      UPDATE screening_tests
      SET status = 'expired',
          updated_at = NOW()
      WHERE application_id = $1
        AND status = 'pending'
      `,
      [app.application_id],
    );

    token = randomUUID().replaceAll("-", "");
    const genModel = process.env.OPENAI_API_KEY ? SCREENING_GEN_MODEL : "rule_based";

    const testRes = await client.query(
      `
      INSERT INTO screening_tests (
        application_id, candidate_id, job_id, created_by_user_id, access_token, status, expires_at,
        created_at, updated_at, generation_model
      )
      VALUES (
        $1, $2, $3, $4, $5, 'pending', NOW() + INTERVAL '4 hours', NOW(), NOW(), $6
      )
      RETURNING id, expires_at
      `,
      [app.application_id, app.candidate_id, app.job_id, input.userId, token, genModel],
    );

    testId = Number(testRes.rows[0].id);
    expiresAt = String(testRes.rows[0].expires_at);

    for (const q of questions) {
      await client.query(
        `
        INSERT INTO screening_test_questions (test_id, question_type, question_text, sort_order, created_at)
        VALUES ($1, $2, $3, $4, NOW())
        `,
        [testId, q.question_type, q.question_text, q.sort_order],
      );
    }

    await client.query("COMMIT");
    committed = true;
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw e;
  } finally {
    client.release();
  }

  if (committed) {
    await logScreeningAudit({
      event_type: input.reason === "manual_resend" ? "test_resent" : "test_created",
      application_id: input.applicationId,
      test_id: testId,
      candidate_id: candidateId,
      created_by_user_id: input.userId,
      metadata: { reason: input.reason },
    });
  }

  const normalizedOrigin = String(input.origin || "").trim().replace(/\/+$/, "");
  const testUrl = `${normalizedOrigin}/test/${testId}?token=${encodeURIComponent(token)}`;
  let emailSent = false;
  if (candidateEmail && input.sendEmail !== false) {
    try {
      emailSent = await sendScreeningEmail({
        to: candidateEmail,
        candidateName,
        jobTitle,
        testUrl,
        deadlineIso: expiresAt,
      });
    } catch (e) {
      console.error("Failed to send screening email", e);
    }
  }

  try {
    const baseMsg =
      input.reason === "manual_resend"
        ? "Screening test link regenerated"
        : "Screening test generated";
    const statusSuffix =
      input.sendEmail === false
        ? " (email skipped)"
        : !candidateEmail
          ? " (no candidate email — share link manually)"
          : emailSent
            ? " and emailed to candidate"
            : " (email delivery failed — share link manually)";
    await pool.query(
      `
      INSERT INTO candidate_activity (candidate_id, type, description, created_at)
      VALUES ($1, 'Screening', $2, NOW())
      `,
      [candidateId, `${baseMsg}${statusSuffix}`],
    );
  } catch {
    // optional table guard
  }

  return { testId, testUrl, expiresAt, emailSent };
}

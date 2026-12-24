import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { sendEmailMessage } from "@/lib/sendEmail";
import { buildCandidateEmailTemplate } from "@/lib/candidateEmailTemplate";
import { jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 25;

export const runtime = "nodejs";

function parseEmails(input: string) {
  return Array.from(
    new Set(
      String(input || "")
        .split(/[,;\n]+/)
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

function displayNameFromEmail(email: string) {
  const local = String(email || "").split("@")[0] || "";
  const cleaned = local.replace(/[._-]+/g, " ").trim();
  if (!cleaned) return "Candidate";
  return cleaned
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const recipients = parseEmails(String((body as { emails?: unknown }).emails || ""));
    if (recipients.length === 0) return NextResponse.json({ error: "At least one email is required" }, { status: 400 });
    if (recipients.length > MAX_RECIPIENTS) {
      return NextResponse.json({ error: `Maximum ${MAX_RECIPIENTS} unique recipients per send.` }, { status: 400 });
    }
    const invalid = recipients.find((e) => !EMAIL_RE.test(e));
    if (invalid) return NextResponse.json({ error: `Invalid email: ${invalid}` }, { status: 400 });

    const jobRes = await query(
      `
      SELECT id, title, company, location, description, employment_type, open_positions
      FROM jobs
      WHERE id = $1
        AND ${jobEditPredicate("jobs", "$2")}
      LIMIT 1
      `,
      [jobId, user.user_id]
    );
    if (jobRes.rowCount === 0) {
      return NextResponse.json({ error: `Job not found (id=${jobId})` }, { status: 404 });
    }
    const job = jobRes.rows[0] as {
      id: number;
      title: string;
      company: string;
      location: string;
      description: string | null;
      employment_type: string | null;
      open_positions: number | null;
    };

    const rawSubject = typeof (body as { subject?: unknown }).subject === "string"
      ? (body as { subject: string }).subject
      : `Job Opportunity - ${job.title}`;
    const subject = rawSubject.replace(/[\r\n]+/g, " ").trim().slice(0, 200) || `Job Opportunity - ${job.title}`;

    const message =
      (typeof (body as { message?: unknown }).message === "string" ? (body as { message: string }).message.trim().slice(0, 4000) : "") ||
      `We are hiring for ${job.title}. Please find the job details below and share interested profiles.`;

    if (!process.env.RESEND_API_KEY && !process.env.SMTP_HOST) {
      return NextResponse.json({ error: "Email provider is not configured" }, { status: 503 });
    }

    const sentEmails: string[] = [];
    const failedEmails: Array<{ email: string; error: string }> = [];
    for (const to of recipients) {
      const candidateName = displayNameFromEmail(to);
      const { html, text } = buildCandidateEmailTemplate({
        candidateName,
        paragraphs: [message, `Please find the job description for ${job.title}.`],
        job: {
          title: job.title,
          company: job.company,
          location: job.location,
          employmentType: job.employment_type ?? "Full Time",
          openPositions: job.open_positions ?? 1,
          description: job.description || "Not provided",
        },
      });
      const result = await sendEmailMessage({ to: [to], subject, html, text });
      if (!result.sent) {
        failedEmails.push({ email: to, error: result.detail || "Failed to send JD" });
      } else {
        sentEmails.push(to);
      }
    }

    if (sentEmails.length > 0) {
      await writeAuditLog({
        actorUserId: user.user_id,
        action: "job.jd_sent",
        metadata: { job_id: jobId, sent_count: sentEmails.length, failed_count: failedEmails.length },
      });
    }

    if (sentEmails.length === 0) {
      return NextResponse.json(
        { error: failedEmails[0]?.error || "Failed to send JD", sent: 0, attempted: recipients.length, failed_emails: failedEmails },
        { status: 502 }
      );
    }

    return NextResponse.json({
      ok: failedEmails.length === 0,
      sent: sentEmails.length,
      attempted: recipients.length,
      failed_emails: failedEmails,
    });
  } catch (error) {
    console.error("Error sending JD", error);
    return NextResponse.json({ error: "Failed to send JD" }, { status: 500 });
  }
}

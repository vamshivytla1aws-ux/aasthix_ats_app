import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { sendEmailMessage } from "@/lib/sendEmail";
import { buildCandidateEmailTemplate } from "@/lib/candidateEmailTemplate";
import { jobAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const runtime = "nodejs";

function parseEmails(input: string) {
  return String(input || "")
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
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

    const body = await request.json();
    const recipientsRaw = String(body?.emails || "");
    const recipients = parseEmails(recipientsRaw);
    if (recipients.length === 0) return NextResponse.json({ error: "At least one email is required" }, { status: 400 });
    const invalid = recipients.find((e) => !EMAIL_RE.test(e));
    if (invalid) return NextResponse.json({ error: `Invalid email: ${invalid}` }, { status: 400 });

    const jobRes = await query(
      `
      SELECT id, title, company, location, description, employment_type, open_positions
      FROM jobs
      WHERE id = $1
        AND ${jobAccessPredicate("jobs", "$2")}
      LIMIT 1
      `,
      [jobId, user.user_id]
    );
    if (jobRes.rowCount === 0) {
      return NextResponse.json({ error: `Job not found (id=${jobId})` }, { status: 404 });
    }
    const job = jobRes.rows[0] as any;

    const subject = String(body?.subject || `Job Opportunity - ${job.title}`);
    const message =
      String(body?.message || "").trim() ||
      `We are hiring for ${job.title}. Please find the job details below and share interested profiles.`;

    if (!process.env.RESEND_API_KEY && !process.env.SMTP_HOST) {
      return NextResponse.json({ error: "Email provider is not configured" }, { status: 500 });
    }

    let sent = 0;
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
      const result = await sendEmailMessage({
        to: [to],
        subject,
        html,
        text,
      });
      if (!result.sent) {
        return NextResponse.json(
          { error: result.detail || "Failed to send JD" },
          { status: result.reason === "email_not_configured" ? 503 : 502 }
        );
      }
      sent += 1;
    }

    return NextResponse.json({ ok: true, sent, attempted: recipients.length });
  } catch (error: any) {
    console.error("Error sending JD", error);
    return NextResponse.json({ error: error?.message || "Failed to send JD" }, { status: 500 });
  }
}


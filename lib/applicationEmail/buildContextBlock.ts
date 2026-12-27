import { redactResumePiiForAi } from "@/lib/candidates/piiRedaction";

export const EMAIL_CANDIDATE_PLACEHOLDER = "[[CANDIDATE_NAME]]";
export const EMAIL_RECRUITER_PLACEHOLDER = "[[RECRUITER_NAME]]";

/**
 * Build plain-text, PII-free context for the email draft model.
 * Replaces candidate/recruiter names with placeholders and strips contact info;
 * restore placeholders locally via `restoreEmailPlaceholders()` after generation.
 */
export function buildApplicationEmailContextBlock(
  row: Record<string, unknown>,
  jobDescriptionExcerpt: string | null
): string {
  const known = {
    fullName: typeof row.candidate_full_name === "string" ? row.candidate_full_name : null,
    email: typeof row.candidate_email === "string" ? row.candidate_email : null,
    phone: typeof row.candidate_phone === "string" ? row.candidate_phone : null,
  };
  const lines: string[] = [];
  lines.push(`Application ID: ${row.id}`);
  lines.push(`Pipeline stage: ${row.stage}`);
  lines.push(`Candidate: ${EMAIL_CANDIDATE_PLACEHOLDER}`);
  lines.push(`Job: ${row.job_title ?? ""} at ${row.job_company ?? ""}`);
  if (row.job_location) lines.push(`Location: ${String(row.job_location)}`);
  if (row.assigned_recruiter_name) lines.push(`Assigned recruiter: ${EMAIL_RECRUITER_PLACEHOLDER}`);
  lines.push("");
  lines.push("## Job description (excerpt)");
  lines.push(redactResumePiiForAi((jobDescriptionExcerpt || "(none)").trim() || "(none)", known));
  return lines.join("\n");
}

export function restoreEmailPlaceholders(
  text: string,
  row: Record<string, unknown>
): string {
  const candidateName = String(row.candidate_full_name ?? "Candidate").trim() || "Candidate";
  const recruiterName = String(row.assigned_recruiter_name ?? "Recruiting Team").trim() || "Recruiting Team";
  return text
    .replaceAll(EMAIL_CANDIDATE_PLACEHOLDER, candidateName)
    .replaceAll(EMAIL_RECRUITER_PLACEHOLDER, recruiterName);
}

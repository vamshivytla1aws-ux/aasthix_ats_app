type InterviewInviteDraftInput = {
  candidateName?: string | null;
  candidateEmail?: string | null;
  jobTitle?: string | null;
  company?: string | null;
  jobLocation?: string | null;
  jdExcerpt?: string | null;
  interviewDateTimeLabel: string;
  timezoneLabel?: string | null;
  meetingMode?: string | null;
  meetingLocation?: string | null;
  meetLink?: string | null;
  panelEmails?: string[];
  durationLabel?: string | null;
  recruiterName?: string | null;
  notes?: string | null;
  isReschedule?: boolean;
};

function clean(value: unknown) {
  return String(value || "").trim();
}

function normalizeParagraphs(lines: string[]) {
  return lines.map((line) => line.trim()).filter(Boolean);
}

function stripCompanyMentions(text: string, company?: string | null) {
  const value = String(text || "");
  const c = clean(company);
  if (!c) return value;
  const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`\\s+at\\s+${escaped}\\b`, "gi"),
    new RegExp(`\\s*\\(${escaped}\\)`, "gi"),
    new RegExp(`\\b${escaped}\\b`, "gi"),
  ];
  let next = value;
  for (const pattern of patterns) {
    next = next.replace(pattern, "");
  }
  return next.replace(/\s{2,}/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();
}

function sanitizeDraftBody(body: string) {
  const lines = String(body || "").split(/\r?\n/);
  const blocked = /^(best regards|regards|thanks|thank you|sincerely|warm regards|kind regards)\b/i;
  const placeholder = /\[(your\s*name|name)\]/i;
  const greeting = /^(hi|hello|dear)\b/i;
  const out: string[] = [];
  let greetingSeen = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (greeting.test(trimmed)) {
      if (greetingSeen) continue;
      greetingSeen = true;
    }
    if (blocked.test(trimmed)) continue;
    if (placeholder.test(trimmed)) continue;
    if (/^aasthix talent$/i.test(trimmed)) continue;
    if (/recruitment team$/i.test(trimmed)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function buildExactInterviewDateTimeLabel(input: InterviewInviteDraftInput) {
  const base = clean(input.interviewDateTimeLabel);
  const tz = clean(input.timezoneLabel);
  if (!base) return "";
  if (!tz) return base;
  if (base.toLowerCase().includes(tz.toLowerCase())) return base;
  return `${base} ${tz}`;
}

function normalizeWhitespace(body: string) {
  return body
    .replace(/[ \t]+/g, " ")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function enforceExactInterviewDetails(body: string, input: InterviewInviteDraftInput) {
  const exactDateTimeLabel = buildExactInterviewDateTimeLabel(input);
  const joinLine = input.meetLink
    ? "Please join a few minutes before the scheduled time using the Google Meet link in this invite."
    : clean(input.meetingLocation)
      ? `Please join a few minutes before the scheduled time. Access details: ${clean(input.meetingLocation)}`
      : "Please join a few minutes before the scheduled time.";
  const durationLine = clean(input.durationLabel) ? `Duration: ${clean(input.durationLabel)}.` : "";

  let next = String(body || "");
  next = next.replace(/\bWe will share the Google Meet link with you shortly\.?/gi, "");
  next = next.replace(/\bThe interview is scheduled[^.]*\./gi, "");
  next = next.replace(/\bYour interview is scheduled[^.]*\./gi, "");
  next = next.replace(/\bPlease join[^.]*scheduled time[^.]*\./gi, "");
  next = next.replace(/\bPlease join[^.]*Google Meet[^.]*\./gi, "");
  next = normalizeWhitespace(next);

  const paragraphs = next
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);

  const intro = paragraphs.shift() || "";
  const detailLines = [
    exactDateTimeLabel ? `The interview is scheduled for ${exactDateTimeLabel}.` : "",
    durationLine,
    joinLine,
  ].filter(Boolean);

  const rebuilt = [
    intro,
    detailLines.join(" "),
    ...paragraphs,
  ]
    .filter(Boolean)
    .join("\n\n");

  return normalizeWhitespace(rebuilt);
}

function buildFallbackDraft(input: InterviewInviteDraftInput) {
  const candidateName = clean(input.candidateName) || "Candidate";
  const jobTitle = clean(input.jobTitle) || "the role";
  const meetingMode = clean(input.meetingMode) || (input.meetLink ? "Google Meet" : "Interview");
  const meetingLocation = clean(input.meetingLocation);
  const notes = clean(input.notes);
  const durationLabel = clean(input.durationLabel);

  const subject = input.isReschedule
    ? `Updated interview schedule for ${jobTitle}`
    : `Interview invitation for ${jobTitle}`;

  const exactDateTimeLabel = buildExactInterviewDateTimeLabel(input);
  const paragraphs = normalizeParagraphs([
    `Hi ${candidateName},`,
    input.isReschedule
      ? `Your interview for the ${jobTitle} role has been rescheduled.`
      : `You have been shortlisted for the ${jobTitle} role.`,
    `The interview is scheduled for ${exactDateTimeLabel}.`,
    durationLabel ? `Duration: ${durationLabel}.` : "",
    input.meetLink
      ? "Please join a few minutes before the scheduled time using the Google Meet link in this invite."
      : meetingLocation
        ? `Please join a few minutes before the scheduled time. Access details: ${meetingLocation}`
        : `Interview mode: ${meetingMode}.`,
    notes ? `Additional details: ${notes}` : "",
    "Please let me know if you have any questions.",
  ]);

  const fallbackBody = sanitizeDraftBody(paragraphs.join("\n\n"));
  return {
    source: "fallback" as const,
    subject: stripCompanyMentions(subject, input.company),
    body: stripCompanyMentions(fallbackBody, input.company),
  };
}

function restorePlaceholders(text: string, input: InterviewInviteDraftInput): string {
  const candidateName = clean(input.candidateName) || "Candidate";
  const recruiterName = clean(input.recruiterName) || "Aasthix Talent";
  const exactDateTime = buildExactInterviewDateTimeLabel(input);
  const meetLink = clean(input.meetLink);
  const meetingLocation = clean(input.meetingLocation);
  const notes = clean(input.notes);
  return text
    .replaceAll("[[CANDIDATE_NAME]]", candidateName)
    .replaceAll("[[RECRUITER_NAME]]", recruiterName)
    .replaceAll("[[INTERVIEW_DATETIME]]", exactDateTime)
    .replaceAll("[[MEET_LINK]]", meetLink)
    .replaceAll("[[MEETING_DETAILS]]", meetingLocation)
    .replaceAll("[[NOTES]]", notes);
}

/** Redact candidate/panel/recruiter PII and raw notes before calling OpenAI. */
function redactJdPii(text: string): string {
  return String(text || "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, "[redacted-phone]")
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .slice(0, 4000);
}

export async function draftInterviewInviteWithAi(
  input: InterviewInviteDraftInput
): Promise<{ source: "ai" | "fallback"; subject: string; body: string }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const fallback = buildFallbackDraft(input);
  if (!apiKey) return fallback;

  const model = process.env.EMAIL_DRAFT_MODEL?.trim() || "gpt-4o-mini";
  // Zero-PII-to-OpenAI: only role metadata and opaque placeholders leave the server.
  const context = [
    "Candidate: [[CANDIDATE_NAME]]",
    `Job title: ${stripCompanyMentions(clean(input.jobTitle), input.company)}`,
    `Job location: ${clean(input.jobLocation) || ""}`,
    "Interview datetime: [[INTERVIEW_DATETIME]]",
    `Meeting mode: ${clean(input.meetingMode) || (input.meetLink ? "Google Meet" : "")}`,
    `Has Google Meet link: ${input.meetLink ? "yes" : "no"}`,
    `Has additional access details: ${clean(input.meetingLocation) ? "yes" : "no"}`,
    `Duration: ${clean(input.durationLabel) || ""}`,
    `Has recruiter notes: ${clean(input.notes) ? "yes" : "no"}`,
    `Reschedule: ${input.isReschedule ? "yes" : "no"}`,
    "",
    "Job description excerpt (PII redacted):",
    redactJdPii(input.jdExcerpt || "") || "(none)",
  ].join("\n");

  const userPrompt = [
    "You are writing an interview invitation email for an ATS platform.",
    "Keep the exact placeholders [[CANDIDATE_NAME]] and [[INTERVIEW_DATETIME]] verbatim wherever referring to the candidate name or interview date/time.",
    "If Has additional access details is yes, include [[MEETING_DETAILS]] verbatim. If Has recruiter notes is yes, include a short line referencing [[NOTES]] verbatim.",
    "Write the email like a real recruiter would write it. The tone should be polite, simple, professional, and natural. It should not sound overly formal, robotic, promotional, or AI-generated.",
    "Use plain text only. No Markdown, asterisks, bullets, emojis, or HTML.",
    'Do not add unnecessary greetings like "I hope this email finds you well."',
    'Do not use generic AI-style phrases such as "we are delighted", "exciting opportunity", "seamless experience", or "kindly be informed."',
    "Keep the email short and realistic.",
    "Write only the subject and email body.",
    "When Has Google Meet link is yes, invite the candidate to join through the Google Meet link in this invite and ask them to join a few minutes before the scheduled time.",
    "Do not say the Google Meet link will be shared later if Has Google Meet link is yes.",
    "Do not mention any company name anywhere in subject or body.",
    "Do not add sign-off lines like Best regards / Thanks / recruiter name.",
    "If this is a reschedule, make that clear naturally.",
    "Use the JD context to make the message feel tailored to the role, but do not invent facts.",
    'Return JSON only with keys "subject" and "body".',
    "",
    context,
  ].join("\n");

  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.35,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You help recruiters draft plain-text interview invitation emails. Output valid JSON only. Preserve all [[PLACEHOLDER]] tokens verbatim. Never invent compensation, office addresses, interviewers, durations, or logistics.",
          },
          { role: "user", content: userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error("draftInterviewInviteWithAi", res.status, detail.slice(0, 300));
      return fallback;
    }

    const json = await res.json();
    const raw = json?.choices?.[0]?.message?.content;
    if (!raw || typeof raw !== "string") return fallback;

    const parsed = JSON.parse(raw) as { subject?: unknown; body?: unknown };
    const restoredSubject = restorePlaceholders(clean(parsed.subject).slice(0, 500), input);
    const restoredBody = restorePlaceholders(clean(parsed.body).slice(0, 100_000), input);
    const subject = stripCompanyMentions(restoredSubject, input.company);
    const body = enforceExactInterviewDetails(
      sanitizeDraftBody(stripCompanyMentions(restoredBody, input.company)),
      input
    );
    if (!subject || !body) return fallback;

    return { source: "ai", subject, body };
  } catch (error) {
    console.error("draftInterviewInviteWithAi", error);
    return fallback;
  }
}

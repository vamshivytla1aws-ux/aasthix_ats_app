export type WhatsAppIntent =
  | "confirm_interview"
  | "reschedule_request"
  | "salary_query"
  | "availability_update"
  | "offer_question"
  | "withdraw"
  | "opt_out"
  | "general";

export type WhatsAppTriageResult = {
  intent: WhatsAppIntent;
  label: string;
  tone: "emerald" | "amber" | "sky" | "rose" | "slate";
  suggested_replies: string[];
};

const INTENT_META: Record<WhatsAppIntent, { label: string; tone: WhatsAppTriageResult["tone"] }> = {
  confirm_interview: { label: "Confirmed", tone: "emerald" },
  reschedule_request: { label: "Reschedule", tone: "amber" },
  salary_query: { label: "CTC / Salary", tone: "sky" },
  availability_update: { label: "Availability", tone: "sky" },
  offer_question: { label: "Offer query", tone: "amber" },
  withdraw: { label: "Withdrawing", tone: "rose" },
  opt_out: { label: "Opt-out", tone: "rose" },
  general: { label: "Reply", tone: "slate" },
};

/**
 * Instant, zero-PII deterministic intent triage for inbound WhatsApp messages
 * plus recruiter-ready one-click reply chips.
 */
export function triageInboundWhatsApp(
  rawBody: string,
  context: { candidateName?: string | null; jobTitle?: string | null } = {}
): WhatsAppTriageResult {
  const text = String(rawBody || "").trim().toLowerCase();
  const firstName =
    String(context.candidateName || "there")
      .trim()
      .split(/\s+/)[0] || "there";
  const role = String(context.jobTitle || "this role").trim() || "this role";

  let intent: WhatsAppIntent = "general";

  if (/^(stop|unsubscribe|opt\s*out|dnd|do not message)\b/i.test(text)) {
    intent = "opt_out";
  } else if (/\b(withdraw|not interested|no longer interested|accepted another|joining elsewhere|drop my application|please cancel)\b/i.test(text)) {
    intent = "withdraw";
  } else if (/\b(reschedule|postpone|move the interview|change the time|can'?t make it|cannot attend|conflict|busy at that time|different slot|another slot)\b/i.test(text)) {
    intent = "reschedule_request";
  } else if (/\b(offer|joining date|notice buyout|stipend|agreement|sign|signing|probation|document)\b/i.test(text)) {
    intent = "offer_question";
  } else if (/\b(salary|ctc|compensation|package|budget|pay|lpa|expected)\b/i.test(text)) {
    intent = "salary_query";
  } else if (/\b(available|availability|free at|free on|tomorrow|monday|tuesday|wednesday|thursday|friday|am|pm|ist|slot)\b/i.test(text) && !/\b(confirm|confirmed|yes,? i will join)\b/i.test(text)) {
    intent = "availability_update";
  } else if (/\b(confirm|confirmed|yes|i'?ll be there|will attend|sounds good|works for me|ok|okay|sure|looking forward|accepted)\b/i.test(text)) {
    intent = "confirm_interview";
  }

  const repliesByIntent: Record<WhatsAppIntent, string[]> = {
    confirm_interview: [
      `Thanks ${firstName}! You're all set — we look forward to speaking with you.`,
      `Great, thank you for confirming! Please let me know if you need the meeting link resent.`,
      `Confirmed! Feel free to reach out here if anything changes before the call.`,
    ],
    reschedule_request: [
      `No problem at all, ${firstName}! Could you share 2–3 slots (IST) that work better for you?`,
      `Sure, I'd be happy to reschedule your ${role} interview. Are you free tomorrow or the day after?`,
      `Got it — I'll send you an updated booking link shortly so you can pick the most convenient slot.`,
    ],
    salary_query: [
      `Thanks for asking, ${firstName}. The band for ${role} depends on experience — could you confirm your current & expected CTC?`,
      `Happy to walk through the compensation breakup on a quick 5-minute call. When are you free today?`,
      `Our budget is competitive for the role. I'll share detailed numbers once we align on expectations.`,
    ],
    availability_update: [
      `Thanks for sharing your availability, ${firstName}! I'm locking in the slot with the panel and will send the invite shortly.`,
      `Got it! Let me confirm with the interviewer and get back to you within the hour.`,
      `Perfect, I'll send a Google Calendar invite with the Meet link shortly.`,
    ],
    offer_question: [
      `Thanks for checking, ${firstName}! Let's hop on a quick call so I can answer all your questions about the offer terms.`,
      `Happy to clarify! Could you share which section of the offer letter you'd like me to review?`,
      `I've flagged this with our HR team and will share an update shortly.`,
    ],
    withdraw: [
      `Thanks for letting us know, ${firstName}. We respect your decision and wish you all the best!`,
      `Understood — we'll update your application accordingly. Do stay in touch for future roles.`,
    ],
    opt_out: [
      `You've been opted out of WhatsApp updates. Please reach out by email if you need anything.`,
    ],
    general: [
      `Thanks for your message, ${firstName}! I'll check and get back to you shortly.`,
      `Appreciate the quick update! Would a brief 5-minute call work today to discuss next steps?`,
      `Received — thank you! I'll follow up with you soon regarding ${role}.`,
    ],
  };

  return {
    intent,
    ...INTENT_META[intent],
    suggested_replies: repliesByIntent[intent],
  };
}

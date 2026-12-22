import { createHmac } from "node:crypto";
import { z } from "zod";

export const statuses = [
  "SUBMITTED", "PENDING_FEEDBACK", "SCREENING", "SCREENING_REJECTED", "INTERVIEW_SCHEDULED",
  "INTERVIEW_COMPLETED", "L1_CLEARED", "L1_REJECTED", "L2_SCHEDULED", "L2_CLEARED", "L2_REJECTED",
  "HR_ROUND", "ON_HOLD", "SELECTED", "OFFER_PENDING", "OFFER_RELEASED", "OFFER_ACCEPTED",
  "OFFER_DECLINED", "JOINING_PENDING", "JOINED", "NO_SHOW", "WITHDRAWN", "REJECTED", "UNKNOWN",
  "REVIEW_REQUIRED",
] as const;
export type Status = typeof statuses[number];
export const actions = ["", "Request client feedback", "Schedule L2", "Confirm interview status",
  "Follow up with HR", "Confirm offer acceptance", "Confirm joining", "Review feedback"] as const;
export const classification = z.object({ status: z.enum(statuses), nextAction: z.enum(actions) }).strict();
export type Classification = z.infer<typeof classification>;

const rules: Array<[RegExp, Status, Classification["nextAction"]?]> = [
  [/\boffer (?:declined|rejected)\b/i, "OFFER_DECLINED"],
  [/\boffer (?:accepted|acceptance confirmed)\b/i, "OFFER_ACCEPTED", "Confirm joining"],
  [/\b(?:not joined|yet to join|joining pending)\b/i, "JOINING_PENDING", "Confirm joining"],
  [/\bjoined\b/i, "JOINED"],
  [/\boffer (?:released|sent|issued)\b/i, "OFFER_RELEASED", "Confirm offer acceptance"],
  [/\boffer (?:pending|awaited)\b/i, "OFFER_PENDING", "Follow up with HR"],
  [/\b(not selected|not shortlisted)\b/i, "REJECTED"],
  [/\bselected\b/i, "SELECTED", "Follow up with HR"],
  [/\b(?:no[- ]show|did not attend)\b/i, "NO_SHOW"],
  [/\b(?:withdrawn|not interested)\b/i, "WITHDRAWN"],
  [/\b(?:screen(?:ing)?[\s,–-]+reject(?:ed)?|reject(?:ed)? (?:at|in) screening)\b/i, "SCREENING_REJECTED"],
  [/\bl2[\s,-]+reject(?:ed)?\b/i, "L2_REJECTED"],
  [/\bl2[\s,-]+clear(?:ed)?\b/i, "L2_CLEARED"],
  [/\bl2[\s,-]+scheduled\b/i, "L2_SCHEDULED", "Confirm interview status"],
  [/\bl1[\s,-]+reject(?:ed)?\b/i, "L1_REJECTED"],
  [/\bl1[\s,-]+clear(?:ed)?\b/i, "L1_CLEARED", "Schedule L2"],
  [/\binterview completed\b/i, "INTERVIEW_COMPLETED", "Request client feedback"],
  [/\binterview scheduled\b/i, "INTERVIEW_SCHEDULED", "Confirm interview status"],
  [/\bhr round\b/i, "HR_ROUND", "Follow up with HR"],
  [/\bon hold\b/i, "ON_HOLD"],
  [/\b(?:waiting for (?:customer|client)(?: response| feedback)|pending feedback|awaiting feedback|no feedback)\b/i, "PENDING_FEEDBACK", "Request client feedback"],
  [/^screen(?:ing)?\.?$/i, "SCREENING"],
  [/^reject(?:ed)?[.!]?$/i, "REJECTED"],
];

export function classifyRules(feedback: string): Classification {
  if (!feedback.trim()) return { status: "SUBMITTED", nextAction: "Request client feedback" };
  // Contradictory text and explicit contingencies need review.
  if (/\b(if|might|possibly|tentative|not yet|unconfirmed)\b/i.test(feedback) ||
      (/\bselected\b/i.test(feedback) && /\breject(?:ed)?\b/i.test(feedback))) {
    return { status: "REVIEW_REQUIRED", nextAction: "Review feedback" };
  }
  const rule = rules.find(([pattern]) => pattern.test(feedback));
  return rule ? { status: rule[1], nextAction: rule[2] || "" } : { status: "REVIEW_REQUIRED", nextAction: "Review feedback" };
}

export function validDay(value: string): string | null {
  const local = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value);
  const iso = local ? `${local[3]}-${local[2]}-${local[1]}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export function offsetDay(day: string, delta: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function indiaTime(now: Date) {
  const shifted = new Date(now.getTime() + 330 * 60_000);
  const local = shifted.toISOString();
  return { day: local.slice(0, 10), time: local.slice(11, 16), weekday: shifted.getUTCDay() };
}

export function noticeDays(value: string) {
  if (/^(immediate(?:ly)?|available now)$/i.test(value)) return 0;
  const match = /^(\d{1,3})(?:\s*(day|week|month)s?)?$/i.exec(value);
  if (!match) return null;
  return Number(match[1]) * ({ week: 7, month: 30 }[match[2]?.toLowerCase()] ?? 1);
}

export function ctcPaise(value: string) {
  const match = /^(?:₹|inr\s*)?(\d+(?:\.\d+)?)\s*(lpa|lakhs?|l|k|pa|per annum)?$/i.exec(value.replace(/,/g, "").trim());
  if (!match) return null;
  const unit = match[2]?.toLowerCase() || "";
  const factor = unit === "k" ? 1000 : /^(l|lpa|lakhs?)$/.test(unit) ? 100000 : 1;
  const paise = Math.round(Number(match[1]) * factor * 100);
  return Number.isSafeInteger(paise) ? paise : null;
}

export const normalizeLabel = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export const normalizeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : "";
export const normalizePhone = (value: string) => value.replace(/\D/g, "").replace(/^(?:0091|91)(?=\d{10}$)/, "");
export function identityKey(value: string) {
  const secret = process.env.RECRUITMENT_IDENTITY_SECRET;
  if (!secret || secret.length < 32) throw new Error("Configure a dedicated recruitment identity secret (32 characters or longer).");
  return createHmac("sha256", secret).update(value).digest("hex");
}

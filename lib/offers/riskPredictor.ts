export type OfferRiskSignal = {
  accept_probability: number; // 0-100
  ghost_risk: "low" | "medium" | "high";
  factors: string[];
  nudges: string[];
};

export type OfferRiskInput = {
  status: string;
  offer_kind?: string | null;
  ctc_annual?: number | string | null;
  expected_salary?: number | string | null;
  monthly_stipend?: number | string | null;
  notice_period?: string | null;
  sent_at?: string | Date | null;
  viewed_at?: string | Date | null;
  signed_at?: string | Date | null;
  expiry_date?: string | Date | null;
  last_inbound_whatsapp_at?: string | Date | null;
  last_outbound_whatsapp_at?: string | Date | null;
  now?: Date;
};

function parseNoticeDays(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (s.includes("immediate") || s === "0") return 0;
  const m = s.match(/(\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (s.includes("month")) return n * 30;
  if (s.includes("week")) return n * 7;
  return n;
}

function hoursBetween(from?: string | Date | null, to = new Date()): number | null {
  if (!from) return null;
  const d = from instanceof Date ? from : new Date(from);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, (to.getTime() - d.getTime()) / (1000 * 60 * 60));
}

/**
 * Zero-PII deterministic predictor for offer acceptance probability & ghosting risk.
 * Uses only numeric compensation ratios, timestamps, and notice duration.
 */
export function predictOfferOutcome(input: OfferRiskInput): OfferRiskSignal {
  const status = String(input.status || "").toLowerCase();
  const now = input.now ?? new Date();

  if (status === "signed") {
    return {
      accept_probability: 100,
      ghost_risk: "low",
      factors: ["Offer electronically signed"],
      nudges: ["Proceed with onboarding packet and joining-date confirmation."],
    };
  }
  if (["declined", "withdrawn", "expired", "rejected"].includes(status)) {
    return {
      accept_probability: 0,
      ghost_risk: "high",
      factors: [`Offer is ${status}`],
      nudges: [],
    };
  }

  let score = 68;
  const factors: string[] = [];
  const nudges: string[] = [];
  let ghostPoints = 0;

  // 1. Compensation alignment (employment offers only)
  const isInternship = String(input.offer_kind || "").toLowerCase() === "internship";
  const ctc = Number(input.ctc_annual || 0);
  const expected = Number(input.expected_salary || 0);
  if (!isInternship && ctc > 0 && expected > 0) {
    const ratio = ctc / expected;
    if (ratio >= 1.05) {
      score += 14;
      factors.push(`Offer exceeds expectation (+${Math.round((ratio - 1) * 100)}%)`);
    } else if (ratio >= 0.95) {
      score += 6;
      factors.push("Offer matches expected CTC band");
    } else if (ratio >= 0.85) {
      score -= 10;
      ghostPoints += 20;
      factors.push(`Offer is ${Math.round((1 - ratio) * 100)}% below expected CTC`);
      nudges.push("Highlight variable pay, joining bonus, or growth milestone review.");
    } else {
      score -= 22;
      ghostPoints += 35;
      factors.push(`Offer is ${Math.round((1 - ratio) * 100)}% below expected CTC`);
      nudges.push("Call candidate directly to discuss compensation gap before expiry.");
    }
  } else if (isInternship) {
    const stipend = Number(input.monthly_stipend || 0);
    if (stipend > 0) {
      score += 8;
      factors.push("Paid internship stipend included");
    } else {
      factors.push("Unpaid learning internship");
      nudges.push("Emphasize mentorship, completion certificate, and PPO conversion path.");
    }
  }

  // 2. Notice period friction
  const noticeDays = parseNoticeDays(input.notice_period);
  if (noticeDays != null) {
    if (noticeDays <= 15) {
      score += 6;
      factors.push("Short notice period (low counter-offer window)");
    } else if (noticeDays >= 60) {
      score -= 8;
      ghostPoints += 15;
      factors.push(`Long notice period (${noticeDays}d) increases drop-off risk`);
      nudges.push("Schedule bi-weekly warm check-ins during notice period.");
    }
  }

  // 3. View / signature velocity
  const sentHours = hoursBetween(input.sent_at, now);
  const viewedHours = hoursBetween(input.viewed_at, now);
  if (status === "viewed" && viewedHours != null) {
    if (viewedHours <= 24) {
      score += 8;
      factors.push("Candidate recently viewed the offer");
    } else if (viewedHours >= 48) {
      score -= 14;
      ghostPoints += 30;
      factors.push(`Viewed ${Math.round(viewedHours / 24)}d ago without signing`);
      nudges.push("Send a quick WhatsApp nudge asking if there are any questions on terms.");
    }
  } else if (status === "sent" && sentHours != null && sentHours >= 48) {
    score -= 12;
    ghostPoints += 35;
    factors.push(`Unopened ${Math.round(sentHours / 24)}d after sending`);
    nudges.push("Resend link via WhatsApp/email and confirm candidate received it.");
  }

  // 4. WhatsApp engagement
  const lastReplyHours = hoursBetween(input.last_inbound_whatsapp_at, now);
  if (lastReplyHours != null && lastReplyHours <= 48) {
    score += 7;
    ghostPoints = Math.max(0, ghostPoints - 15);
    factors.push("Active WhatsApp engagement in last 48h");
  } else if (input.last_outbound_whatsapp_at && lastReplyHours == null && sentHours != null && sentHours >= 48) {
    ghostPoints += 15;
    factors.push("No inbound WhatsApp reply yet");
  }

  // 5. Expiry urgency
  if (input.expiry_date) {
    const exp = input.expiry_date instanceof Date ? input.expiry_date : new Date(input.expiry_date);
    if (!Number.isNaN(exp.getTime())) {
      const hoursLeft = (exp.getTime() - now.getTime()) / (1000 * 60 * 60);
      if (hoursLeft > 0 && hoursLeft <= 48) {
        ghostPoints += 20;
        factors.push("Offer expires within 48 hours");
        nudges.push("Follow up today or proactively extend the expiry window.");
      } else if (hoursLeft <= 0) {
        score = Math.min(score, 20);
        ghostPoints = Math.max(ghostPoints, 80);
        factors.push("Offer expiry date has passed");
        nudges.push("Extend expiry date and re-notify candidate.");
      }
    }
  }

  const accept_probability = Math.max(5, Math.min(98, Math.round(score)));
  const ghost_risk: "low" | "medium" | "high" =
    ghostPoints >= 50 || accept_probability < 45
      ? "high"
      : ghostPoints >= 25 || accept_probability < 68
        ? "medium"
        : "low";

  if (nudges.length === 0) {
    nudges.push("Momentum looks strong — keep communication responsive until signature.");
  }

  return {
    accept_probability,
    ghost_risk,
    factors: factors.slice(0, 4),
    nudges: nudges.slice(0, 2),
  };
}

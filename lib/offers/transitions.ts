export type OfferStatus =
  | "draft"
  | "pending_approval"
  | "approved"
  | "rejected"
  | "sent"
  | "viewed"
  | "signed"
  | "declined"
  | "expired"
  | "withdrawn";

const TERMINAL_STATUSES = new Set<OfferStatus>(["signed", "declined", "expired", "withdrawn"]);

const ESIGN_RANK: Record<string, number> = {
  sent: 1,
  viewed: 2,
  signed: 3,
  declined: 3,
  expired: 3,
  withdrawn: 3,
};

export function isTerminalOfferStatus(status: string | null | undefined): boolean {
  return TERMINAL_STATUSES.has(String(status || "").toLowerCase() as OfferStatus);
}

/**
 * Ensures out-of-order e-sign webhook deliveries never regress a terminal or viewed offer.
 */
export function canApplyEsignStatus(
  currentStatus: string | null | undefined,
  nextStatus: "viewed" | "signed" | "declined" | "expired" | "withdrawn"
): boolean {
  const cur = String(currentStatus || "").toLowerCase() as OfferStatus;
  if (TERMINAL_STATUSES.has(cur)) return false;
  if (cur === "draft" || cur === "pending_approval" || cur === "rejected") return false;
  const curRank = ESIGN_RANK[cur] ?? 0;
  const nextRank = ESIGN_RANK[nextStatus] ?? 0;
  return nextRank > curRank;
}

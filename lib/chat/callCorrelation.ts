import { randomUUID } from "node:crypto";

function sanitizeCorrelation(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 120);
}

export function resolveCallCorrelationId(input: {
  correlationHeader?: string | null;
  idempotencyHeader?: string | null;
}): string {
  const correlation = sanitizeCorrelation(String(input.correlationHeader || "").trim());
  if (correlation) return correlation;
  const idempotency = sanitizeCorrelation(String(input.idempotencyHeader || "").trim());
  if (idempotency) return idempotency;
  return `call-${randomUUID()}`;
}

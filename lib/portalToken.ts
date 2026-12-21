import crypto from "node:crypto";

export function generateOpaqueToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash("sha256").update(token.trim()).digest("hex");
}

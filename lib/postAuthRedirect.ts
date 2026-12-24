"use client";

import { resolveDefaultLandingPath } from "@/lib/defaultLandingPath";

export function safeAuthDestination(next: string | null): string | null {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") ||
      next.includes("\\") || Array.from(next).some(character => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) return null;
  return next;
}

/**
 * After login/signup cookie is set: honor `next` when safe, else role-aware default.
 */
export async function navigateAfterAuthSession(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const next = safeAuthDestination(params.get("next"));
  // Chat checks the session on arrival and provides its own recovery screen.
  if (next?.split(/[?#]/, 1)[0] === "/chat-app") {
    window.location.replace(next);
    return;
  }
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (!res.ok) {
      window.location.assign("/dashboard");
      return;
    }
    const me = (await res.json()) as {
      user?: { role?: string };
      permissions?: Record<string, boolean>;
    };
    const role = (me.user?.role || "user").toLowerCase();
    if (role === "employee") {
      window.location.assign(next && next.startsWith("/hrms") ? next : "/hrms");
      return;
    }
    if (next) {
      window.location.assign(next);
      return;
    }
    const path = resolveDefaultLandingPath(role, me.permissions || {});
    window.location.assign(path);
  } catch {
    window.location.assign("/dashboard");
  }
}

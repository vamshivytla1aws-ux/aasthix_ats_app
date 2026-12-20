"use client";

import Link from "next/link";
import React, { useEffect, useState } from "react";
import Toast from "@/components/Toast";
import { APP_CONFIG } from "@/lib/config";
import { navigateAfterAuthSession, safeAuthDestination } from "@/lib/postAuthRedirect";
import { UI } from "@/lib/ui";

export default function LoginForm({ employeePortal = false, next }: { employeePortal?: boolean; next?: string }) {
  const [allowSignup, setAllowSignup] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const nextDestination = safeAuthDestination(next ?? null);
  const nextQuery = nextDestination ? `?next=${encodeURIComponent(nextDestination)}` : "";

  useEffect(() => {
    setReady(true);
    const msg = new URLSearchParams(window.location.search).get("message");
    if (msg) setInfo(msg);
  }, []);

  useEffect(() => {
    fetch("/api/auth/config")
      .then((r) => r.json())
      .then((d: { allowOpenSignup?: boolean }) => setAllowSignup(Boolean(d.allowOpenSignup)))
      .catch(() => setAllowSignup(false));
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setInfo(null);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email, password, ...(employeePortal ? { portal: "employee" } : {}),
          // Keep desktop and other landing pages through first sign-in.
          next: new URLSearchParams(window.location.search).get("next"),
        }),
      });

      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Login failed");
      }

      const data = await res.json();
      if (data.requiresPasswordChange) {
        window.location.assign(data.setupPath);
        return;
      }
      await navigateAfterAuthSession();
    } catch (err: any) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {info && <Toast message={info} variant="success" onClose={() => setInfo(null)} autoHideMs={3500} />}
      {error && <Toast message={error} variant="error" onClose={() => setError(null)} autoHideMs={3500} />}

      <div className="w-full">
        <div className="space-y-6">
          <div className="space-y-2">
            <div className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--ats-primary)]">Welcome back</div>
            <h1 className="font-display text-3xl font-semibold text-[var(--ats-text)]">{employeePortal ? "Employee HRMS sign in" : "Sign in to your workspace"}</h1>
            <div className="text-sm leading-6 text-[var(--ats-text-muted)]">
              {employeePortal ? "View your profile, payslips, leave and attendance using your employee account." : `Sign in to ${APP_CONFIG.appName}. ${APP_CONFIG.tagline}`}
            </div>
          </div>

          <form method="post" onSubmit={onSubmit}>
            <fieldset disabled={!ready || submitting} className="space-y-4">
            <div>
              <label htmlFor="login-email" className={UI.label}>Email</label>
              <input
                id="login-email"
                autoComplete="username"
                type="email"
                className={UI.input}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="you@example.com"
              />
            </div>

            <div>
              <label htmlFor="login-password" className={UI.label}>Password</label>
              <input
                id="login-password"
                autoComplete="current-password"
                type="password"
                className={UI.input}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                placeholder="********"
              />
            </div>

            <button type="submit" disabled={submitting} className={["w-full", UI.primaryButton].join(" ")}>
              {submitting && (
                <span
                  className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                  aria-hidden="true"
                />
              )}
              {submitting ? "Signing in..." : "Sign in"}
            </button>
            </fieldset>
          </form>

          <Link href={(employeePortal ? "/login" : "/employee/login") + nextQuery} className="text-sm font-medium text-[var(--ats-primary)] hover:underline">
            {employeePortal ? "HR / recruitment sign in" : "Employee HRMS sign in"}
          </Link>
          {employeePortal ? <p className="text-xs text-[var(--ats-text-muted)]">Use the email and password provided by your HR team. Contact HR if you need access.</p> : allowSignup ? (
            <div className="text-xs leading-6 text-[var(--ats-text-muted)]">
              Don&apos;t have an account?{" "}
              <Link href={`/signup${nextQuery}`} className="font-medium text-[var(--ats-primary)] hover:underline">
                Create one
              </Link>
              .
            </div>
          ) : (
            <div className="text-xs leading-6 text-[var(--ats-text-muted)]">
              Need access? Ask your workspace administrator for a temporary password.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

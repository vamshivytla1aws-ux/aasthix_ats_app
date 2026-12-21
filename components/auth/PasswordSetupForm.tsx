"use client";

import { FormEvent, useEffect, useState } from "react";
import { navigateAfterAuthSession } from "@/lib/postAuthRedirect";
import { SETUP_PASSWORD_MIN_LENGTH, setupPasswordError } from "@/lib/passwordSetupValidation";
import { UI } from "@/lib/ui";

export default function PasswordSetupForm() {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => setReady(true), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = setupPasswordError(password, confirmation);
    if (!ready || busy) return;
    if (validation) {
      setError(validation);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/complete-password-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirmation }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        setExpired(Boolean(result.signInAgain));
        setError(result.error || "Could not save your password. Try again.");
        return;
      }
      setPassword("");
      setConfirmation("");
      await navigateAfterAuthSession();
    } catch {
      setError("Could not save your password. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function backToSignIn() {
    const url = new URL(window.location.href);
    url.searchParams.delete("setup");
    window.location.replace(url);
  }

  return <div data-chat-recovery className="space-y-5">
    <div className="space-y-2">
      <h1 className="font-display text-3xl font-semibold text-[var(--ats-text)]">Set your new password</h1>
      <p className="text-sm text-[var(--ats-text-muted)]">Choose a password with at least {SETUP_PASSWORD_MIN_LENGTH} characters to finish signing in.</p>
    </div>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {!expired && <form className="space-y-4" method="post" onSubmit={submit}>
      <fieldset disabled={!ready || busy} className="space-y-4">
      <label className={UI.label}>New password
        <input className={UI.input} type="password" autoComplete="new-password" required minLength={SETUP_PASSWORD_MIN_LENGTH}
          value={password} onChange={event => setPassword(event.target.value)} />
      </label>
      <label className={UI.label}>Confirm new password
        <input className={UI.input} type="password" autoComplete="new-password" required
          value={confirmation} onChange={event => setConfirmation(event.target.value)} />
      </label>
      <button type="submit" className={`w-full ${UI.primaryButton}`}>{busy ? "Saving…" : "Set password and continue"}</button>
      </fieldset>
    </form>}
    <button type="button" className={UI.secondaryButton} onClick={backToSignIn}>Back to sign in</button>
  </div>;
}

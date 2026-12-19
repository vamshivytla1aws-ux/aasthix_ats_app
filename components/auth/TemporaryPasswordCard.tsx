"use client";

import { useState } from "react";
import { UI } from "@/lib/ui";

export type TemporaryCredential = {
  email: string;
  password: string;
  expiresAt: string;
  loginPath: string;
};

export default function TemporaryPasswordCard({ credential, onDismiss }: { credential: TemporaryCredential; onDismiss: () => void }) {
  const [message, setMessage] = useState("");
  const loginUrl = new URL(credential.loginPath, window.location.origin).href;

  async function copy() {
    try {
      await navigator.clipboard.writeText(credential.password);
      setMessage("Password copied.");
    } catch {
      setMessage("Select the password and copy it manually.");
    }
  }

  return <section aria-label="Temporary sign-in details" className="space-y-3 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 text-sm">
    <h3 className="font-semibold">Temporary sign-in details</h3>
    <p>Share the sign-in link, work email and temporary password privately. The password is shown here once. The user will set a new one when they sign in.</p>
    <dl className="space-y-2">
      <div><dt className="font-medium">Sign-in link</dt><dd><a href={loginUrl} className="break-all underline">{loginUrl}</a></dd></div>
      <div><dt className="font-medium">Work email</dt><dd className="break-all">{credential.email}</dd></div>
      <div><dt className="font-medium">Temporary password</dt><dd><code className="select-all break-all">{credential.password}</code></dd></div>
      <div><dt className="font-medium">Expires</dt><dd>{new Date(credential.expiresAt).toLocaleString()}</dd></div>
    </dl>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={UI.primaryButton} onClick={copy}>Copy password</button>
      <button type="button" className={UI.secondaryButton} onClick={onDismiss}>Done</button>
    </div>
    <p role="status">{message}</p>
  </section>;
}

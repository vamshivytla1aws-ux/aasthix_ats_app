"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export default function ChatError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [fallbackId, setFallbackId] = useState("unavailable");

  useEffect(() => {
    setFallbackId(String(Date.now()));
    console.error("[chat-route-error]", {
      message: error?.message,
      digest: error?.digest,
      stack: error?.stack,
      ts: new Date().toISOString(),
    });
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="w-full max-w-xl rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm dark:border-rose-900 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Chat is temporarily unavailable
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          Please reload chat. If this keeps happening, share this diagnostic ID with support:
        </p>
        <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
          {error?.digest || fallbackId}
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-xl bg-[#0f766e] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59]"
          >
            Reload chat
          </button>
          <Link
            href="/dashboard"
            className="rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Go to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}

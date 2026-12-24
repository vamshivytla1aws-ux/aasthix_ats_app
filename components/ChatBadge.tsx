"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetchJson } from "@/lib/apiClient";
import { MessageSquare } from "lucide-react";
import { isNavItemVisible } from "@/lib/dashboardNavConfig";
import { useAuthSession } from "@/lib/useAuthSession";

export default function ChatBadge({ variant = "default" }: { variant?: "default" | "shell" }) {
  const [count, setCount] = useState(0);
  const { data: me } = useAuthSession();
  const errorCountRef = useRef(0);
  const allowed = Boolean(
    me &&
      isNavItemVisible(
        { permissionKey: "chat.view" },
        (me.user?.role || "user").toLowerCase(),
        me.permissions || {},
      ),
  );

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      if (cancelled) return;
      if (typeof document === "undefined" || !document.hidden) {
        try {
          const data = await apiFetchJson<{ total_unread: number }>("/api/chat/unread", {
            redirectOnUnauthorized: false,
          });
          if (!cancelled) {
            setCount(data.total_unread ?? 0);
            errorCountRef.current = 0;
          }
        } catch {
          errorCountRef.current = Math.min(errorCountRef.current + 1, 3);
        }
      }
      if (!cancelled) {
        const delay = Math.min(15_000 * Math.pow(2, errorCountRef.current), 120_000);
        timer = setTimeout(poll, delay);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [allowed]);

  if (!allowed) return null;

  const cls =
    variant === "shell"
      ? "relative rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-white transition hover:bg-white/20"
      : "relative rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-3 py-2 text-[var(--ats-text)] shadow-[var(--ats-shadow-sm)] transition hover:border-[var(--ats-border-strong)] hover:bg-[var(--ats-bg-panel)]";

  return (
    <Link href="/chat" className={cls} title="Chat" aria-label={count > 0 ? `Chat (${count} unread)` : "Chat"}>
      <MessageSquare className="h-4 w-4" aria-hidden />
      {count > 0 ? (
        <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-[var(--ats-danger)] px-1.5 py-0.5 text-center text-[10px] font-semibold text-white shadow-sm">
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </Link>
  );
}

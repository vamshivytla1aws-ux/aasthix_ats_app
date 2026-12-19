"use client";

import React from "react";
import { MessageSquare, Moon, Search, Sun } from "lucide-react";
import DesktopSettingsButton from "@/components/chat/DesktopSettingsButton";
import styles from "@/app/(dashboard)/chat/chat-v2.module.css";

type DesktopTitlebarProps = {
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onFocusSearch: () => void;
  unreadTotal: number;
};

export default function DesktopTitlebar({
  theme,
  onToggleTheme,
  onFocusSearch,
  unreadTotal,
}: DesktopTitlebarProps) {
  return (
    <header className={styles.desktopTitlebar}>
      <div className="flex items-center gap-2.5">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-[var(--chat-primary)] text-white shadow-sm">
          <MessageSquare className="h-4 w-4" />
        </span>
        <span className="text-[13px] font-bold tracking-tight text-[var(--chat-text)]">
          Aasthix Chat
        </span>
        {unreadTotal > 0 ? (
          <span className="rounded-full bg-[var(--chat-surface-teal)] px-2 py-0.5 text-[10px] font-bold text-[var(--chat-primary)]">
            {unreadTotal} unread
          </span>
        ) : null}
      </div>

      <button
        type="button"
        onClick={onFocusSearch}
        className={`${styles.desktopTitlebarInteractive} flex h-7 w-full max-w-md items-center justify-between gap-2 rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 text-xs text-[var(--chat-muted)] transition hover:border-[var(--chat-border-strong)] hover:text-[var(--chat-text)]`}
        title="Search conversations (Ctrl+K)"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Search messages, people, files</span>
        </span>
        <kbd className="rounded border border-[var(--chat-border)] bg-[var(--chat-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--chat-soft)]">
          Ctrl+K
        </kbd>
      </button>

      <div className={`${styles.desktopTitlebarInteractive} flex items-center gap-1.5`}>
        <button
          type="button"
          onClick={onToggleTheme}
          className="grid h-8 w-8 place-items-center rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface)] text-[var(--chat-muted)] transition hover:border-[var(--chat-border-strong)] hover:text-[var(--chat-text)]"
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <DesktopSettingsButton />
      </div>
    </header>
  );
}

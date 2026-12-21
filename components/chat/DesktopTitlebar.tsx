"use client";

import React, { useEffect, useRef, useState } from "react";
import { Minus, Moon, Search, Square, Sun, X } from "lucide-react";
import DesktopSettingsButton from "@/components/chat/DesktopSettingsButton";
import { getDesktopBridge } from "@/lib/chat/desktopBridge";
import styles from "@/app/(dashboard)/chat/chat-v2.module.css";

type DesktopTitlebarProps = {
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onFocusSearch: () => void;
  unreadTotal: number;
};

type MenuKey = "chat" | "view" | "window";

type MenuAction =
  | "reload"
  | "hardReload"
  | "toggleDevTools"
  | "zoomIn"
  | "zoomOut"
  | "resetZoom"
  | "toggleFullscreen"
  | "checkForUpdates"
  | "minimize"
  | "quit";

const MENU_ITEMS: Record<
  MenuKey,
  Array<{ label: string; shortcut?: string; action?: MenuAction; divider?: boolean }>
> = {
  chat: [
    { label: "Reload", shortcut: "Ctrl+R", action: "reload" },
    { label: "Hard Reload", shortcut: "Ctrl+Shift+R", action: "hardReload" },
    { label: "Check for Updates", action: "checkForUpdates" },
    { label: "", divider: true },
    { label: "Quit", shortcut: "Alt+F4", action: "quit" },
  ],
  view: [
    { label: "Zoom In", shortcut: "Ctrl++", action: "zoomIn" },
    { label: "Zoom Out", shortcut: "Ctrl+-", action: "zoomOut" },
    { label: "Reset Zoom", shortcut: "Ctrl+0", action: "resetZoom" },
    { label: "", divider: true },
    { label: "Toggle Developer Tools", shortcut: "F12", action: "toggleDevTools" },
  ],
  window: [
    { label: "Toggle Full Screen", shortcut: "F11", action: "toggleFullscreen" },
    { label: "Minimize", action: "minimize" },
  ],
};

export default function DesktopTitlebar({
  theme,
  onToggleTheme,
  onFocusSearch,
  unreadTotal,
}: DesktopTitlebarProps) {
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const handleAction = async (action?: MenuAction) => {
    if (!action) return;
    setOpenMenu(null);
    const bridge = getDesktopBridge();
    if (bridge?.runMenuAction) {
      await bridge.runMenuAction(action).catch(() => {});
      return;
    }
    if (action === "reload" || action === "hardReload") {
      window.location.reload();
    }
  };

  return (
    <header className={styles.desktopTitlebar}>
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="flex items-center gap-2 pr-1">
          <span className="font-display whitespace-nowrap text-[14px] font-bold tracking-tighter text-[var(--chat-text)]">
            AASTHIX
          </span>
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--chat-primary)]" />
          <span className="whitespace-nowrap text-[12px] font-medium text-[var(--chat-muted)]">
            Chat
          </span>
        </div>

        <div
          ref={menuContainerRef}
          className={`${styles.desktopTitlebarInteractive} relative hidden items-center gap-0.5 sm:flex`}
        >
          {(["chat", "view", "window"] as MenuKey[]).map((key) => {
            const label = key === "chat" ? "App" : key === "view" ? "View" : "Window";
            const isOpen = openMenu === key;
            return (
              <div key={key} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(isOpen ? null : key)}
                  onMouseEnter={() => {
                    if (openMenu) setOpenMenu(key);
                  }}
                  className={[
                    "rounded-md px-2 py-1 text-[12px] font-medium transition",
                    isOpen
                      ? "bg-[var(--chat-surface-teal)] text-[var(--chat-text)]"
                      : "text-[var(--chat-muted)] hover:bg-[var(--chat-surface)] hover:text-[var(--chat-text)]",
                  ].join(" ")}
                >
                  {label}
                </button>
                {isOpen ? (
                  <div className="absolute left-0 top-full z-50 mt-1 w-52 rounded-xl border border-[var(--chat-border-strong)] bg-[var(--chat-surface)] p-1 text-xs text-[var(--chat-text)] shadow-2xl">
                    {MENU_ITEMS[key].map((item, idx) =>
                      item.divider ? (
                        <div key={`div-${idx}`} className="my-1 h-px bg-[var(--chat-border)]" />
                      ) : (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => void handleAction(item.action)}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[var(--chat-surface-teal)]"
                        >
                          <span>{item.label}</span>
                          {item.shortcut ? (
                            <span className="text-[10px] text-[var(--chat-soft)]">{item.shortcut}</span>
                          ) : null}
                        </button>
                      )
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {unreadTotal > 0 ? (
          <span className="ml-1 whitespace-nowrap rounded-full bg-[var(--chat-surface-teal)] px-2 py-0.5 text-[10px] font-bold text-[var(--chat-primary)]">
            {unreadTotal} unread
          </span>
        ) : null}
      </div>

      <button
        type="button"
        onClick={onFocusSearch}
        className={`${styles.desktopTitlebarInteractive} flex h-7 w-full max-w-sm items-center justify-between gap-2 rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 text-xs text-[var(--chat-muted)] transition hover:border-[var(--chat-border-strong)] hover:text-[var(--chat-text)]`}
        title="Search conversations (Ctrl+K)"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Search messages, people, files</span>
        </span>
        <kbd className="shrink-0 rounded border border-[var(--chat-border)] bg-[var(--chat-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--chat-soft)]">
          Ctrl+K
        </kbd>
      </button>

      <div className={`${styles.desktopTitlebarInteractive} flex shrink-0 items-center gap-1.5`}>
        <button
          type="button"
          onClick={onToggleTheme}
          className="grid h-7 w-7 place-items-center rounded-md border border-[var(--chat-border)] bg-[var(--chat-surface)] text-[var(--chat-muted)] transition hover:border-[var(--chat-border-strong)] hover:text-[var(--chat-text)]"
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>
        <DesktopSettingsButton />
        {typeof window !== "undefined" && getDesktopBridge() ? (
          <div className="ml-1 flex items-center gap-0.5 border-l border-[var(--chat-border)] pl-1.5">
            <button
              type="button"
              onClick={() => void getDesktopBridge()?.minimizeWindow()}
              className="grid h-7 w-8 place-items-center rounded-md text-[var(--chat-muted)] transition hover:bg-[var(--chat-surface)] hover:text-[var(--chat-text)]"
              title="Minimize"
              aria-label="Minimize window"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void getDesktopBridge()?.maximizeRestoreWindow()}
              className="grid h-7 w-8 place-items-center rounded-md text-[var(--chat-muted)] transition hover:bg-[var(--chat-surface)] hover:text-[var(--chat-text)]"
              title="Maximize / Restore"
              aria-label="Maximize or restore window"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void getDesktopBridge()?.closeWindow()}
              className="grid h-7 w-8 place-items-center rounded-md text-[var(--chat-muted)] transition hover:bg-rose-500/90 hover:text-white"
              title="Close"
              aria-label="Close window"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}

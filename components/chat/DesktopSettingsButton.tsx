"use client";

import React, { useEffect, useRef, useState } from "react";
import { Monitor, Settings2, X } from "lucide-react";
import { getDesktopBridge, type DesktopDiagnostics } from "@/lib/chat/desktopBridge";

export default function DesktopSettingsButton() {
  const ref = useRef<HTMLDivElement>(null);
  const [hasBridge, setHasBridge] = useState(false);
  const [open, setOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DesktopDiagnostics | null>(null);
  const [savingKey, setSavingKey] = useState<"launchAtLogin" | "minimizeToTray" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setHasBridge(true);
    bridge.getDiagnostics().then(setDiagnostics).catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  if (!hasBridge) return null;

  const refreshDiagnostics = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const next = await bridge.getDiagnostics();
      setDiagnostics(next);
    } catch {
      /* ignore transient diagnostics error */
    }
  };

  const toggleLaunchAtLogin = async (nextValue: boolean) => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setSavingKey("launchAtLogin");
    setErrorMsg(null);
    try {
      await bridge.setLaunchAtLogin(nextValue);
      await refreshDiagnostics();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not update launch setting.");
    } finally {
      setSavingKey(null);
    }
  };

  const toggleMinimizeToTray = async (nextValue: boolean) => {
    const bridge = getDesktopBridge();
    if (!bridge?.setMinimizeToTray) return;
    setSavingKey("minimizeToTray");
    setErrorMsg(null);
    try {
      await bridge.setMinimizeToTray(nextValue);
      await refreshDiagnostics();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not update tray setting.");
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void refreshDiagnostics();
        }}
        className="grid h-9 w-9 place-items-center rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] text-[var(--chat-muted)] transition hover:bg-[var(--chat-surface-teal)] hover:text-[var(--chat-primary)]"
        title="Desktop app settings"
        aria-label="Desktop app settings"
        aria-expanded={open}
      >
        <Settings2 className="h-[17px] w-[17px]" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Desktop app settings"
          className="absolute right-0 z-30 mt-2 w-72 rounded-2xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-3.5 text-[var(--chat-text)] shadow-xl"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Monitor className="h-4 w-4 text-[var(--chat-primary)]" />
              <span className="text-sm font-semibold">Desktop App</span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-[var(--chat-muted)] hover:bg-[var(--chat-surface-soft)] hover:text-[var(--chat-text)]"
              aria-label="Close desktop settings"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {errorMsg ? (
            <div role="alert" className="mb-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-500">
              {errorMsg}
            </div>
          ) : null}

          <div className="space-y-2.5 text-xs">
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface-soft)] px-3 py-2">
              <span className="font-medium">Launch at login</span>
              <input
                type="checkbox"
                checked={Boolean(diagnostics?.launchAtLogin)}
                disabled={savingKey === "launchAtLogin"}
                onChange={(e) => void toggleLaunchAtLogin(e.target.checked)}
                className="h-4 w-4 accent-[var(--chat-primary)]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface-soft)] px-3 py-2">
              <span className="font-medium">Minimize to tray on close</span>
              <input
                type="checkbox"
                checked={diagnostics?.minimizeToTray !== false}
                disabled={savingKey === "minimizeToTray" || !getDesktopBridge()?.setMinimizeToTray}
                onChange={(e) => void toggleMinimizeToTray(e.target.checked)}
                className="h-4 w-4 accent-[var(--chat-primary)]"
              />
            </label>

            {diagnostics ? (
              <div className="rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface-soft)] px-3 py-2 text-[11px] text-[var(--chat-muted)]">
                <div className="flex justify-between">
                  <span>Version</span>
                  <span className="font-medium text-[var(--chat-text)]">
                    v{diagnostics.appVersion} ({diagnostics.channel})
                  </span>
                </div>
                <div className="mt-1 truncate" title={diagnostics.targetUrl}>
                  {diagnostics.targetUrl}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

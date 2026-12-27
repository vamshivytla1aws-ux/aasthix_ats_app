"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { ATS_EASE } from "@/components/ui/MotionPrimitives";

/**
 * Shared portaled confirmation (and optional text-input prompt) dialog.
 * Sits at z-[150] — above standard dialogs (120) and below Toasts (160).
 */
export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  promptLabel,
  promptPlaceholder,
  initialPromptValue = "",
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** When set, shows an optional input field and passes its string value to onConfirm. */
  promptLabel?: string;
  promptPlaceholder?: string;
  initialPromptValue?: string;
  onConfirm: (value: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialPromptValue);

  useEffect(() => {
    if (open) setValue(initialPromptValue);
  }, [open, initialPromptValue]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, busy, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[150]" data-ats-nested-dialog="true">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.14, ease: ATS_EASE }}
        className="absolute inset-0 bg-slate-950/50 backdrop-blur-[1px]"
        onClick={() => !busy && onClose()}
        aria-hidden
      />
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.18, ease: ATS_EASE }}
          className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        >
          <h2 id="confirm-dialog-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          {description ? (
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">{description}</p>
          ) : null}
          {promptLabel ? (
            <label className="mt-3 block text-xs font-medium text-slate-700 dark:text-slate-300">
              {promptLabel}
              <textarea
                rows={2}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={promptPlaceholder}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
          ) : null}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onConfirm(value)}
              className={[
                "rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50",
                destructive
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-[#0f766e] hover:bg-[#0d5f59]",
              ].join(" ")}
            >
              {busy ? "Working…" : confirmLabel}
            </button>
          </div>
        </motion.div>
      </div>
    </div>,
    document.body
  );
}

"use client";

import React, { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { UI } from "@/lib/ui";
import { ATS_EASE, ATS_SPRING } from "@/components/ui/MotionPrimitives";

type FilterDrawerProps = {
  open: boolean;
  title?: string;
  onClose: () => void;
  onApply?: () => void;
  onReset?: () => void;
  children: React.ReactNode;
};

/**
 * Right-side filter panel (Oracle-style) with animated slide-over entrance.
 */
export default function FilterDrawer({
  open,
  title = "Filters",
  onClose,
  onApply,
  onReset,
  children,
}: FilterDrawerProps) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.button
            type="button"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: ATS_EASE }}
            className="fixed inset-0 z-[60] bg-slate-900/40 backdrop-blur-[1px] dark:bg-black/50"
            aria-label="Close filters"
            onClick={onClose}
          />
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={ATS_SPRING}
            className="fixed right-0 top-0 z-[70] flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
            role="dialog"
            aria-modal="true"
            aria-labelledby="filter-drawer-title"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
              <h2 id="filter-drawer-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {title}
              </h2>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-2.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
            <div className="mobile-safe-bottom flex gap-2 border-t border-slate-200 p-4 dark:border-slate-700 sm:pb-4">
              {onReset ? (
                <button type="button" onClick={onReset} className={UI.secondaryButton + " flex-1 justify-center py-2 text-sm"}>
                  Reset
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  onApply?.();
                  onClose();
                }}
                className={UI.primaryButton + " flex-1 justify-center py-2 text-sm"}
              >
                Apply
              </button>
            </div>
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}

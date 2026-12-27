"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ATS_EASE } from "@/components/ui/MotionPrimitives";

/**
 * Portaled hover/focus/click preview popover that never clips inside
 * `overflow-x-auto` tables. Users can move their cursor inside the popup
 * to scroll long lists or click links without dismissing it.
 */
export default function HoverPreviewCard({
  trigger,
  content,
  widthPx = 320,
  disabled = false,
  className = "",
}: {
  trigger: React.ReactNode;
  content: React.ReactNode;
  widthPx?: number;
  disabled?: boolean;
  className?: string;
}) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placeAbove: boolean }>({
    top: 0,
    left: 0,
    placeAbove: false,
  });

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current != null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const estimatedHeight = 220;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
    const top = placeAbove ? Math.max(margin, rect.top - 8) : Math.min(window.innerHeight - margin, rect.bottom + 8);
    const maxLeft = window.innerWidth - widthPx - margin;
    const left = Math.max(margin, Math.min(maxLeft, rect.left));
    setPos({ top, left, placeAbove });
  }, [widthPx]);

  const openCard = useCallback(() => {
    if (disabled) return;
    cancelClose();
    updatePosition();
    setOpen(true);
  }, [disabled, cancelClose, updatePosition]);

  const scheduleClose = useCallback(() => {
    if (pinned) return;
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 140);
  }, [pinned, cancelClose]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setOpen(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current && target && triggerRef.current.contains(target)) return;
      const card = document.querySelector("[data-ats-hover-card='open']");
      if (card && target && card.contains(target)) return;
      setPinned(false);
      setOpen(false);
    };
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open, updatePosition]);

  useEffect(() => () => cancelClose(), [cancelClose]);

  if (disabled) return <div className={className}>{trigger}</div>;

  return (
    <div
      ref={triggerRef}
      className={`inline-flex max-w-full ${className}`.trim()}
      onMouseEnter={openCard}
      onMouseLeave={scheduleClose}
      onFocus={openCard}
      onBlur={scheduleClose}
      onClick={(e) => {
        e.stopPropagation();
        const nextPinned = !pinned;
        setPinned(nextPinned);
        if (nextPinned) openCard();
        else setOpen(false);
      }}
    >
      {trigger}
      {typeof document !== "undefined"
        ? createPortal(
            <AnimatePresence>
              {open ? (
                <motion.div
                  data-ats-hover-card="open"
                  role="dialog"
                  aria-label="Details preview"
                  initial={{ opacity: 0, y: pos.placeAbove ? 6 : -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: pos.placeAbove ? 4 : -4, scale: 0.97 }}
                  transition={{ duration: 0.14, ease: ATS_EASE }}
                  onMouseEnter={cancelClose}
                  onMouseLeave={scheduleClose}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: "fixed",
                    top: pos.placeAbove ? undefined : pos.top,
                    bottom: pos.placeAbove ? window.innerHeight - pos.top : undefined,
                    left: pos.left,
                    width: widthPx,
                    maxWidth: "calc(100vw - 24px)",
                    zIndex: 145,
                  }}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 text-left shadow-2xl ring-1 ring-slate-900/5 dark:border-slate-700 dark:bg-slate-900 dark:ring-white/10"
                >
                  {content}
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body
          )
        : null}
    </div>
  );
}

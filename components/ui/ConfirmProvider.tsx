"use client";

import React, { useCallback, useEffect, useState } from "react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

export type AppConfirmOptions = {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
};

export type AppPromptOptions = AppConfirmOptions & {
  promptLabel?: string;
  promptPlaceholder?: string;
  initialValue?: string;
};

type PendingRequest = {
  mode: "confirm" | "prompt";
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  promptLabel?: string;
  promptPlaceholder?: string;
  initialPromptValue?: string;
  resolve: (result: boolean | string | null) => void;
};

type Listener = (req: PendingRequest | null) => void;

let activeListener: Listener | null = null;
const queue: PendingRequest[] = [];
let current: PendingRequest | null = null;

function flush() {
  if (!current && queue.length > 0) {
    current = queue.shift() || null;
  }
  activeListener?.(current);
}

function enqueue(req: PendingRequest) {
  queue.push(req);
  flush();
}

/**
 * Promise-based replacement for `window.confirm(...)` that renders the shared
 * portaled `ConfirmDialog` at z-[150] (dark-mode aware, non-blocking).
 */
export function appConfirm(
  message: string,
  options: AppConfirmOptions = {}
): Promise<boolean> {
  if (typeof window === "undefined" || !activeListener) {
    return Promise.resolve(
      typeof window !== "undefined" ? window.confirm(message) : false
    );
  }
  return new Promise<boolean>((resolve) => {
    enqueue({
      mode: "confirm",
      title: options.title ?? "Please confirm",
      description: options.description ?? message,
      confirmLabel: options.confirmLabel ?? (options.destructive ? "Delete" : "Confirm"),
      cancelLabel: options.cancelLabel ?? "Cancel",
      destructive: options.destructive ?? /\b(delete|remove|erase|revoke|cancel|deactivate|permanently)\b/i.test(message),
      resolve: (res) => resolve(Boolean(res)),
    });
  });
}

/**
 * Promise-based replacement for `window.prompt(...)` returning the entered string
 * or `null` if the user cancels.
 */
export function appPrompt(
  message: string,
  defaultValue = "",
  options: AppPromptOptions = {}
): Promise<string | null> {
  if (typeof window === "undefined" || !activeListener) {
    return Promise.resolve(
      typeof window !== "undefined" ? window.prompt(message, defaultValue) : null
    );
  }
  return new Promise<string | null>((resolve) => {
    enqueue({
      mode: "prompt",
      title: options.title ?? "Input required",
      description: options.description,
      confirmLabel: options.confirmLabel ?? "Continue",
      cancelLabel: options.cancelLabel ?? "Cancel",
      destructive: Boolean(options.destructive),
      promptLabel: options.promptLabel ?? message,
      promptPlaceholder: options.promptPlaceholder,
      initialPromptValue: options.initialValue ?? defaultValue,
      resolve: (res) => resolve(typeof res === "string" ? res : null),
    });
  });
}

export default function ConfirmProvider() {
  const [req, setReq] = useState<PendingRequest | null>(null);

  useEffect(() => {
    activeListener = setReq;
    flush();
    return () => {
      if (activeListener === setReq) activeListener = null;
    };
  }, []);

  const settle = useCallback((result: boolean | string | null) => {
    if (!current) return;
    const done = current;
    current = null;
    setReq(null);
    done.resolve(result);
    flush();
  }, []);

  if (!req) return null;

  return (
    <ConfirmDialog
      open
      title={req.title}
      description={req.description}
      confirmLabel={req.confirmLabel}
      cancelLabel={req.cancelLabel}
      destructive={req.destructive}
      promptLabel={req.mode === "prompt" ? req.promptLabel : undefined}
      promptPlaceholder={req.promptPlaceholder}
      initialPromptValue={req.initialPromptValue}
      onConfirm={(value) => settle(req.mode === "prompt" ? value : true)}
      onClose={() => settle(req.mode === "prompt" ? null : false)}
    />
  );
}

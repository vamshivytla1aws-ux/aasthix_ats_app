"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { sanitizeHttpUrl } from "@/lib/security";
import { X } from "lucide-react";

type Props = {
  onSelect: (gifUrl: string) => void;
  onClose: () => void;
};

type GifResult = { url: string; preview: string; title: string };

const PRESET_GIFS: GifResult[] = [
  { url: "https://media.giphy.com/media/l0MYt5jPR6QX5APnG/giphy.gif", preview: "https://media.giphy.com/media/l0MYt5jPR6QX5APnG/200w.gif", title: "Thumbs Up" },
  { url: "https://media.giphy.com/media/3o7TKF1fSIs1R19B8k/giphy.gif", preview: "https://media.giphy.com/media/3o7TKF1fSIs1R19B8k/200w.gif", title: "Celebration" },
  { url: "https://media.giphy.com/media/26u4cqiYI30juCOGY/giphy.gif", preview: "https://media.giphy.com/media/26u4cqiYI30juCOGY/200w.gif", title: "Clapping" },
  { url: "https://media.giphy.com/media/3oz8xIsloV320wXJf2/giphy.gif", preview: "https://media.giphy.com/media/3oz8xIsloV320wXJf2/200w.gif", title: "Mind Blown" },
  { url: "https://media.giphy.com/media/BPJmthQ3YRwD6QqcVD/giphy.gif", preview: "https://media.giphy.com/media/BPJmthQ3YRwD6QqcVD/200w.gif", title: "Thank You" },
  { url: "https://media.giphy.com/media/XreQmk7ETCak0/giphy.gif", preview: "https://media.giphy.com/media/XreQmk7ETCak0/200w.gif", title: "LOL" },
  { url: "https://media.giphy.com/media/3oEjI6SIIHBdRxXI40/giphy.gif", preview: "https://media.giphy.com/media/3oEjI6SIIHBdRxXI40/200w.gif", title: "Welcome" },
  { url: "https://media.giphy.com/media/g9582DNuQppxC/giphy.gif", preview: "https://media.giphy.com/media/g9582DNuQppxC/200w.gif", title: "Party" },
];

export default function GifPicker({ onSelect, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [gifUrl, setGifUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [activeTab, setActiveTab] = useState<"presets" | "url">("presets");

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  const safePreviewUrl = sanitizeHttpUrl(gifUrl.trim());

  const handleUrlSubmit = useCallback(() => {
    const safeUrl = sanitizeHttpUrl(gifUrl.trim());
    if (!safeUrl) {
      setUrlError("Enter a valid https:// GIF URL.");
      return;
    }
    try {
      const parsed = new URL(safeUrl);
      const host = parsed.hostname.toLowerCase();
      const pathLower = parsed.pathname.toLowerCase();
      const allowedHost =
        host === "giphy.com" ||
        host.endsWith(".giphy.com") ||
        host === "tenor.com" ||
        host.endsWith(".tenor.com") ||
        host === "imgur.com" ||
        host.endsWith(".imgur.com");
      if (!allowedHost && !pathLower.endsWith(".gif") && !pathLower.endsWith(".webp")) {
        setUrlError("Use a Giphy, Tenor, Imgur, .gif, or .webp URL.");
        return;
      }
      setUrlError(null);
      onSelect(safeUrl);
    } catch {
      setUrlError("Enter a valid https:// GIF URL.");
    }
  }, [gifUrl, onSelect]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="GIF picker"
      className="w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] text-[var(--chat-text)] shadow-xl"
    >
      <div className="flex items-center gap-1 border-b border-[var(--chat-border)] px-2 py-1.5">
        <button
          type="button"
          onClick={() => setActiveTab("presets")}
          className={[
            "rounded-md px-2.5 py-1 text-xs font-semibold transition",
            activeTab === "presets"
              ? "bg-[var(--chat-surface-teal)] text-[var(--chat-primary)]"
              : "text-[var(--chat-muted)] hover:bg-[var(--chat-surface-soft)]",
          ].join(" ")}
        >
          Curated Reactions
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("url")}
          className={[
            "rounded-md px-2.5 py-1 text-xs font-semibold transition",
            activeTab === "url"
              ? "bg-[var(--chat-surface-teal)] text-[var(--chat-primary)]"
              : "text-[var(--chat-muted)] hover:bg-[var(--chat-surface-soft)]",
          ].join(" ")}
        >
          Paste URL
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close GIF picker"
          className="ml-auto rounded-md p-1 text-[var(--chat-muted)] hover:bg-[var(--chat-surface-soft)] hover:text-[var(--chat-text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="max-h-64 overflow-y-auto p-2">
        {activeTab === "presets" ? (
          <div className="grid grid-cols-2 gap-1.5">
            {PRESET_GIFS.map((gif) => (
              <button
                key={gif.url}
                type="button"
                onClick={() => onSelect(gif.url)}
                className="group relative overflow-hidden rounded-lg border border-[var(--chat-border)] transition hover:border-[var(--chat-primary)]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={gif.preview} alt={gif.title} className="h-24 w-full object-cover" loading="lazy" />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 py-1 opacity-0 transition group-hover:opacity-100">
                  <span className="text-[10px] font-medium text-white">{gif.title}</span>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-3 p-1">
            <p className="text-xs text-[var(--chat-muted)]">
              Paste a GIF link from Giphy, Tenor, or Imgur:
            </p>
            <input
              type="url"
              value={gifUrl}
              onChange={(e) => {
                setGifUrl(e.target.value);
                setPreviewFailed(false);
                if (urlError) setUrlError(null);
              }}
              placeholder="https://media.giphy.com/media/.../giphy.gif"
              className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent px-3 py-2 text-xs text-[var(--chat-text)] outline-none focus:border-[var(--chat-primary)]"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleUrlSubmit();
              }}
            />
            {urlError ? <p className="text-[11px] text-rose-500">{urlError}</p> : null}
            {safePreviewUrl && !previewFailed ? (
              <div className="overflow-hidden rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface-soft)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  key={safePreviewUrl}
                  src={safePreviewUrl}
                  alt="GIF preview"
                  className="max-h-32 w-full object-contain"
                  onError={() => setPreviewFailed(true)}
                />
              </div>
            ) : null}
            {safePreviewUrl && previewFailed ? (
              <p className="text-[11px] text-amber-500">Preview could not load from that URL.</p>
            ) : null}
            <button
              type="button"
              onClick={handleUrlSubmit}
              disabled={!gifUrl.trim()}
              className="w-full rounded-lg bg-[var(--chat-primary)] py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
            >
              Send GIF
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

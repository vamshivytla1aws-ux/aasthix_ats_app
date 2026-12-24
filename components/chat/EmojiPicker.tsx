"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EMOJI_CATEGORIES } from "@/lib/chatEmojis";
import { Search, X } from "lucide-react";

type Props = {
  onSelect: (emoji: string) => void;
  onClose: () => void;
};

const STORAGE_KEY = "ats-chat-recent-emojis";
const MAX_RECENT = 24;

// Compact keyword index so searching "smile", "heart", "check", "party", etc. actually works.
const EMOJI_KEYWORDS: Record<string, string> = {
  "😀": "smile happy grin joy",
  "😃": "smile happy grin",
  "😄": "smile laugh happy",
  "😁": "grin beam smile",
  "😆": "laugh lol funny",
  "😅": "sweat nervous relief laugh",
  "😂": "lol laugh tears funny",
  "🤣": "rofl laugh funny",
  "😊": "blush smile warm happy",
  "😉": "wink flirt",
  "😍": "love heart eyes",
  "😘": "kiss love",
  "😎": "cool sunglasses",
  "🤔": "think hmm question",
  "😢": "sad cry tear",
  "😭": "cry sob tears sad",
  "😡": "angry mad rage",
  "🥳": "party celebrate birthday",
  "🙏": "thanks please pray namaste",
  "👍": "thumbs up ok yes like approve good",
  "👎": "thumbs down no dislike bad",
  "👏": "clap applause bravo congrats",
  "🙌": "hooray celebrate praise",
  "🤝": "handshake deal agree partner",
  "💪": "strong muscle flex",
  "❤️": "heart love red",
  "💙": "blue heart love",
  "💚": "green heart love",
  "🔥": "fire hot lit awesome",
  "⭐": "star favorite",
  "✨": "sparkles shine magic new",
  "🎉": "party confetti celebrate congrats",
  "🚀": "rocket launch ship fast",
  "✅": "check done yes complete ok",
  "❌": "cross no cancel fail wrong",
  "⚠️": "warning alert caution",
  "📌": "pin important note",
  "📅": "calendar date schedule meeting",
  "📞": "phone call",
  "💼": "briefcase job work",
  "📧": "email mail message",
};

export default function EmojiPicker({ onSelect, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [activeCategory, setActiveCategory] = useState("recent");
  const [search, setSearch] = useState("");
  const [recentEmojis, setRecentEmojis] = useState<string[]>([]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      if (Array.isArray(stored)) setRecentEmojis(stored.slice(0, MAX_RECENT));
    } catch {
      /* ignore */
    }
  }, []);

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

  const handlePick = useCallback(
    (emoji: string) => {
      onSelect(emoji);
      setRecentEmojis((prev) => {
        const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, MAX_RECENT);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
    },
    [onSelect]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    const matches = new Set<string>();
    for (const cat of EMOJI_CATEGORIES) {
      const catMatch = cat.label.toLowerCase().includes(q);
      for (const e of cat.emojis) {
        const kw = EMOJI_KEYWORDS[e] || "";
        if (e.includes(q) || kw.includes(q) || catMatch) {
          matches.add(e);
        }
      }
    }
    return [...matches];
  }, [search]);

  const displayCategories = filtered
    ? [{ id: "search", label: "Search Results", icon: "🔍", emojis: filtered }]
    : EMOJI_CATEGORIES.map((c) =>
        c.id === "recent" ? { ...c, emojis: recentEmojis.length > 0 ? recentEmojis : c.emojis } : c
      );

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Emoji picker"
      className="w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] text-[var(--chat-text)] shadow-xl"
    >
      <div className="flex items-center gap-0.5 overflow-x-auto border-b border-[var(--chat-border)] px-2 py-1.5">
        {EMOJI_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => {
              setActiveCategory(cat.id);
              setSearch("");
            }}
            title={cat.label}
            aria-label={cat.label}
            className={[
              "rounded-md px-1.5 py-1 text-base transition",
              activeCategory === cat.id && !search
                ? "bg-[var(--chat-surface-teal)]"
                : "hover:bg-[var(--chat-surface-soft)]",
            ].join(" ")}
          >
            {cat.icon}
          </button>
        ))}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close emoji picker"
          className="ml-auto rounded-md p-1 text-[var(--chat-muted)] hover:bg-[var(--chat-surface-soft)] hover:text-[var(--chat-text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="px-2 py-1.5">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--chat-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search (e.g. smile, check, party)…"
            className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent py-1.5 pl-7 pr-2 text-xs text-[var(--chat-text)] outline-none focus:border-[var(--chat-primary)]"
          />
        </div>
      </div>

      <div className="max-h-52 overflow-y-auto px-2 pb-2">
        {displayCategories.map((cat) => {
          if (!search && cat.id !== activeCategory && cat.id !== "search") return null;
          if (cat.emojis.length === 0) return null;
          return (
            <div key={cat.id}>
              <div className="sticky top-0 z-10 bg-[var(--chat-surface)] py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--chat-muted)]">
                {cat.label}
              </div>
              <div className="grid grid-cols-8 gap-0.5">
                {cat.emojis.map((emoji, i) => (
                  <button
                    key={`${cat.id}-${i}`}
                    type="button"
                    onClick={() => handlePick(emoji)}
                    className="rounded-md p-1.5 text-xl transition hover:bg-[var(--chat-surface-soft)]"
                    title={EMOJI_KEYWORDS[emoji]?.split(" ")[0] || emoji}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {filtered && filtered.length === 0 && (
          <div className="py-6 text-center text-xs text-[var(--chat-muted)]">No emojis found</div>
        )}
      </div>
    </div>
  );
}

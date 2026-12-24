"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Lock, Pin, Plus, Search, Trash2, Users, X } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import {
  BOARD_COLUMNS,
  STICKY_COLORS,
  type BoardColumn,
  type StickyNoteColor,
} from "@/lib/pipelineStickyNotes/validation";
import { TEAM_NOTES_API_PATH } from "@/lib/teamNotes";

const COLUMN_LABELS: Record<BoardColumn, string> = {
  follow_up: "Follow-up",
  team_sync: "Team sync",
  done: "Done",
};

const COLOR_DOT: Record<StickyNoteColor, string> = {
  yellow: "bg-amber-200 border-amber-400",
  blue: "bg-sky-300 border-sky-500",
  green: "bg-emerald-300 border-emerald-500",
  pink: "bg-rose-300 border-rose-500",
};

const CARD_BG: Record<StickyNoteColor, string> = {
  yellow: "bg-amber-50/80 border-amber-200 dark:bg-amber-950/25 dark:border-amber-900/60",
  blue: "bg-sky-50/80 border-sky-200 dark:bg-sky-950/25 dark:border-sky-900/60",
  green: "bg-emerald-50/80 border-emerald-200 dark:bg-emerald-950/25 dark:border-emerald-900/60",
  pink: "bg-rose-50/80 border-rose-200 dark:bg-rose-950/25 dark:border-rose-900/60",
};

export type TeamNoteDto = {
  id: number;
  author_user_id: number;
  author_name: string;
  content: string;
  color: StickyNoteColor;
  board_column: BoardColumn;
  is_pinned: boolean;
  visibility: "team" | "private";
  updated_at: string;
  can_edit?: boolean;
};

type NotesResponse = { notes: TeamNoteDto[] };

function TeamNoteCard({
  note,
  canEditNote,
  onUpdated,
  onDeleted,
}: {
  note: TeamNoteDto;
  canEditNote: boolean;
  onUpdated: (n: TeamNoteDto) => void;
  onDeleted: (id: number) => void;
}) {
  const [content, setContent] = useState(note.content);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestContentRef = useRef(note.content);
  const dirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const sourceLinks = [
    ...new Set(
      note.content.match(
        /(?:\/jobs\/\d+|\/candidates\/\d+(?:\?application=\d+)?|\/pipeline\?application=\d+)(?![\w/])/g
      ) ?? []
    ),
  ];

  useEffect(() => {
    if (!dirtyRef.current) {
      setContent(note.content);
      latestContentRef.current = note.content;
    }
  }, [note.content]);

  const flushSave = useCallback(
    async (next: string) => {
      if (!canEditNote) return;
      setSaving(true);
      setSaveError(null);
      try {
        const data = await apiFetchJson<{ note: TeamNoteDto }>(`${TEAM_NOTES_API_PATH}/${note.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: next }),
        });
        dirtyRef.current = latestContentRef.current !== next;
        if (data.note) onUpdated(data.note);
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : "Could not save this note.");
      } finally {
        setSaving(false);
      }
    },
    [canEditNote, note.id, onUpdated]
  );

  function scheduleSave(next: string) {
    if (!canEditNote) return;
    latestContentRef.current = next;
    dirtyRef.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave(next), 450);
  }

  useEffect(() => {
    const noteId = note.id;
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (canEditNote && dirtyRef.current) {
        void fetch(`${TEAM_NOTES_API_PATH}/${noteId}`, {
          method: "PATCH",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: latestContentRef.current }),
        }).catch(() => {});
      }
    };
  }, [canEditNote, note.id]);

  async function patch(p: Record<string, unknown>) {
    if (!canEditNote) return;
    setSaveError(null);
    const payload = dirtyRef.current ? { ...p, content: latestContentRef.current } : p;
    if (dirtyRef.current && saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    try {
      const data = await apiFetchJson<{ note: TeamNoteDto }>(`${TEAM_NOTES_API_PATH}/${note.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if ("content" in payload) dirtyRef.current = false;
      if (data.note) onUpdated(data.note);
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : "Update failed");
    }
  }

  async function handleDelete() {
    if (!canEditNote) return;
    setSaveError(null);
    try {
      dirtyRef.current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      await apiFetchJson(`${TEAM_NOTES_API_PATH}/${note.id}`, { method: "DELETE" });
      onDeleted(note.id);
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : "Delete failed");
      setConfirmDelete(false);
    }
  }

  return (
    <div
      className={[
        "rounded-xl border p-3 shadow-sm transition",
        CARD_BG[note.color] ?? CARD_BG.yellow,
        note.is_pinned ? "ring-2 ring-[#0f766e]/50 dark:ring-teal-500/50" : "",
      ].join(" ")}
    >
      {saveError ? (
        <p
          role="alert"
          className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
        >
          {saveError}{" "}
          <button type="button" className="font-semibold underline" onClick={() => void flushSave(content)}>
            Retry save
          </button>
        </p>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          {note.author_name || "Unknown"}
          {!canEditNote ? (
            <span
              title="Read-only — only the author or an admin can edit this note"
              className="inline-flex items-center gap-0.5 rounded bg-white/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            >
              <Lock className="h-2.5 w-2.5" />
              Read-only
            </span>
          ) : null}
        </span>
        <time
          className="text-[10px] text-slate-500 dark:text-slate-400"
          dateTime={note.updated_at}
          title="Last updated"
        >
          {new Intl.DateTimeFormat("en-IN", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Asia/Kolkata",
          }).format(new Date(note.updated_at))}
        </time>
        <select
          className="ml-auto max-w-[140px] rounded-lg border border-slate-200 bg-white/90 py-0.5 pl-1.5 pr-6 text-[11px] font-medium text-slate-700 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
          disabled={!canEditNote}
          aria-label="Move to column"
          value={note.board_column}
          onChange={(e) => {
            const v = e.target.value as BoardColumn;
            if (v !== note.board_column) void patch({ board_column: v });
          }}
        >
          {BOARD_COLUMNS.map((c) => (
            <option key={c} value={c}>
              {COLUMN_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      <textarea
        className="mb-2 min-h-[76px] w-full resize-y rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 disabled:cursor-default disabled:bg-white/50 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100"
        disabled={!canEditNote}
        readOnly={!canEditNote}
        value={content}
        placeholder={canEditNote ? "Write a follow-up…" : "Empty note"}
        onChange={(e) => {
          const v = e.target.value;
          setContent(v);
          scheduleSave(v);
        }}
        onBlur={() => {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          if (canEditNote && content !== note.content) void flushSave(content);
        }}
      />

      {sourceLinks.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {sourceLinks.map((path) => (
            <a
              key={path}
              href={path}
              className="rounded-md border border-[#0f766e]/20 bg-[#e6f4f1] px-2 py-0.5 text-[11px] font-semibold text-[#0f766e] hover:underline dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
            >
              {path.startsWith("/jobs/")
                ? "Job"
                : path.startsWith("/candidates/")
                  ? "Candidate"
                  : "Application"}{" "}
              {path.match(/\d+$/)?.[0]}
            </a>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 border-t border-slate-200/70 pt-2 dark:border-slate-700/80">
        {canEditNote ? (
          <div className="flex gap-1">
            {STICKY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                className={[
                  "h-5 w-5 rounded-full border-2 transition",
                  COLOR_DOT[c],
                  note.color === c ? "ring-2 ring-[#0f766e]" : "opacity-75 hover:opacity-100",
                ].join(" ")}
                onClick={() => {
                  if (c !== note.color) void patch({ color: c });
                }}
              />
            ))}
          </div>
        ) : (
          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
            {note.is_pinned ? "Pinned" : ""}
          </span>
        )}

        <button
          type="button"
          disabled={!canEditNote}
          aria-label={note.visibility === "private" ? "Make team note" : "Make private note"}
          title={
            canEditNote
              ? note.visibility === "private"
                ? "Private note (click to share with team)"
                : "Team note (click to make private)"
              : note.visibility === "private"
                ? "Private note"
                : "Team note"
          }
          className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-white/70 disabled:opacity-70 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() =>
            void patch({ visibility: note.visibility === "private" ? "team" : "private" })
          }
        >
          {note.visibility === "private" ? (
            <Lock className="h-3 w-3" />
          ) : (
            <Users className="h-3 w-3" />
          )}
          {note.visibility === "private" ? "Private" : "Team"}
        </button>

        {canEditNote ? (
          <>
            <button
              type="button"
              aria-label={note.is_pinned ? "Unpin" : "Pin"}
              className="rounded p-1 text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800"
              onClick={() => void patch({ is_pinned: !note.is_pinned })}
            >
              <Pin className={`h-3.5 w-3.5 ${note.is_pinned ? "text-[#0f766e] dark:text-teal-400" : ""}`} />
            </button>

            {confirmDelete ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                aria-label="Delete"
                className="rounded p-1 text-slate-600 hover:bg-rose-50 hover:text-rose-700 dark:text-slate-300 dark:hover:bg-rose-950/40"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        ) : null}

        {saving ? (
          <span className="text-[10px] font-medium text-[#0f766e] dark:text-teal-400">
            Saving…
          </span>
        ) : null}
      </div>
    </div>
  );
}

export default function TeamNotesBoard({
  canManage,
  currentUserId = null,
  isElevatedAdmin = false,
}: {
  canManage: boolean;
  currentUserId?: number | null;
  isElevatedAdmin?: boolean;
}) {
  const { data, error, isLoading, mutate } = useSWR<NotesResponse>(
    TEAM_NOTES_API_PATH,
    dashboardFetcher,
    { revalidateOnFocus: true }
  );

  const [boardError, setBoardError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [visFilter, setVisFilter] = useState<"all" | "team" | "private">("all");
  const [authorFilter, setAuthorFilter] = useState<string>("all");
  const [colorFilter, setColorFilter] = useState<"all" | StickyNoteColor>("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [quickText, setQuickText] = useState("");
  const [quickCol, setQuickCol] = useState<BoardColumn>("follow_up");
  const [quickVis, setQuickVis] = useState<"team" | "private">("team");
  const [quickColor, setQuickColor] = useState<StickyNoteColor>("yellow");
  const [creating, setCreating] = useState(false);

  const notes = useMemo(() => data?.notes ?? [], [data?.notes]);

  const authors = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of notes) {
      map.set(String(n.author_user_id), n.author_name || `User #${n.author_user_id}`);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return notes.filter((n) => {
      if (visFilter !== "all" && n.visibility !== visFilter) return false;
      if (authorFilter !== "all" && String(n.author_user_id) !== authorFilter) return false;
      if (colorFilter !== "all" && n.color !== colorFilter) return false;
      if (pinnedOnly && !n.is_pinned) return false;
      if (q && !`${n.content} ${n.author_name}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [notes, search, visFilter, authorFilter, colorFilter, pinnedOnly]);

  const byColumn = useMemo(() => {
    const m: Record<BoardColumn, TeamNoteDto[]> = {
      follow_up: [],
      team_sync: [],
      done: [],
    };
    for (const n of filteredNotes) {
      const col = BOARD_COLUMNS.includes(n.board_column as BoardColumn)
        ? (n.board_column as BoardColumn)
        : "follow_up";
      m[col].push(n);
    }
    return m;
  }, [filteredNotes]);

  const hasFilters =
    Boolean(search.trim()) ||
    visFilter !== "all" ||
    authorFilter !== "all" ||
    colorFilter !== "all" ||
    pinnedOnly;

  const clearFilters = () => {
    setSearch("");
    setVisFilter("all");
    setAuthorFilter("all");
    setColorFilter("all");
    setPinnedOnly(false);
  };

  const handleUpdated = useCallback(
    (n: TeamNoteDto) => {
      void mutate(
        (prev) => {
          if (!prev) return prev;
          return { notes: prev.notes.map((x) => (x.id === n.id ? n : x)) };
        },
        { revalidate: false }
      );
    },
    [mutate]
  );

  const handleDeleted = useCallback(
    (id: number) => {
      void mutate(
        (prev) => {
          if (!prev) return prev;
          return { notes: prev.notes.filter((x) => x.id !== id) };
        },
        { revalidate: false }
      );
    },
    [mutate]
  );

  async function addNote(
    column: BoardColumn,
    opts?: { content?: string; visibility?: "team" | "private"; color?: StickyNoteColor }
  ) {
    if (!canManage) return;
    setBoardError(null);
    setCreating(true);
    try {
      await apiFetchJson(TEAM_NOTES_API_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          board_column: column,
          content: opts?.content ?? "",
          visibility: opts?.visibility ?? "team",
          color: opts?.color ?? "yellow",
        }),
      });
      if (opts?.content !== undefined) setQuickText("");
      await mutate();
    } catch (e) {
      setBoardError(e instanceof ApiError ? e.message : "Could not add note");
    } finally {
      setCreating(false);
    }
  }

  function resolveCanEdit(note: TeamNoteDto): boolean {
    if (!canManage) return false;
    if (typeof note.can_edit === "boolean") return note.can_edit;
    if (currentUserId !== null && Number(note.author_user_id) === Number(currentUserId)) {
      return true;
    }
    return isElevatedAdmin && note.visibility !== "private";
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
        {(error as Error)?.message || "Could not load notes"}
        <button type="button" className="ml-2 font-semibold underline" onClick={() => void mutate()}>
          Retry
        </button>
      </div>
    );
  }

  if (isLoading && !data) {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {BOARD_COLUMNS.map((col) => (
          <div
            key={col}
            className="min-h-[280px] space-y-3 rounded-2xl border border-slate-200/90 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="h-5 w-24 animate-pulse rounded bg-slate-200 dark:bg-slate-700" />
            <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800" />
            <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {boardError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
        >
          {boardError}
        </div>
      ) : null}

      {/* Quick Follow-up Composer */}
      {canManage ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!quickText.trim()) return;
            void addNote(quickCol, {
              content: quickText.trim(),
              visibility: quickVis,
              color: quickColor,
            });
          }}
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <input
            type="text"
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            maxLength={8000}
            placeholder="Quick follow-up… (paste /jobs/12 or /candidates/45 to auto-link)"
            className="h-9 min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 outline-none focus:border-[#0f766e] focus:bg-white focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <select
            aria-label="New note column"
            value={quickCol}
            onChange={(e) => setQuickCol(e.target.value as BoardColumn)}
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            {BOARD_COLUMNS.map((c) => (
              <option key={c} value={c}>
                {COLUMN_LABELS[c]}
              </option>
            ))}
          </select>
          <select
            aria-label="New note visibility"
            value={quickVis}
            onChange={(e) => setQuickVis(e.target.value as "team" | "private")}
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="team">Team</option>
            <option value="private">Private</option>
          </select>
          <div className="flex items-center gap-1 px-1">
            {STICKY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`New note color ${c}`}
                onClick={() => setQuickColor(c)}
                className={`h-5 w-5 rounded-full border-2 ${COLOR_DOT[c]} ${
                  quickColor === c ? "ring-2 ring-[#0f766e]" : "opacity-65 hover:opacity-100"
                }`}
              />
            ))}
          </div>
          <button
            type="submit"
            disabled={creating || !quickText.trim()}
            className="inline-flex h-9 items-center gap-1 rounded-xl bg-[#0f766e] px-3.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add follow-up
          </button>
        </form>
      ) : null}

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes or author…"
            className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-[#0f766e] focus:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by visibility"
          value={visFilter}
          onChange={(e) => setVisFilter(e.target.value as "all" | "team" | "private")}
          className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          <option value="all">Visibility: All</option>
          <option value="team">Team notes</option>
          <option value="private">Private notes</option>
        </select>
        <select
          aria-label="Filter by author"
          value={authorFilter}
          onChange={(e) => setAuthorFilter(e.target.value)}
          className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          <option value="all">Author: All</option>
          {authors.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by color"
          value={colorFilter}
          onChange={(e) => setColorFilter(e.target.value as "all" | StickyNoteColor)}
          className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          <option value="all">Color: All</option>
          {STICKY_COLORS.map((c) => (
            <option key={c} value={c}>
              {c.charAt(0).toUpperCase() + c.slice(1)}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setPinnedOnly((p) => !p)}
          className={`inline-flex h-9 items-center gap-1 rounded-xl border px-3 text-xs font-semibold transition ${
            pinnedOnly
              ? "border-[#0d3b38] bg-[#0d3b38] text-white dark:border-teal-500 dark:bg-teal-600"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          }`}
        >
          <Pin className="h-3.5 w-3.5" />
          Pinned
        </button>
        {hasFilters ? (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:text-teal-300 dark:hover:bg-teal-950/50"
          >
            <X className="h-3.5 w-3.5" />
            Clear
          </button>
        ) : null}
      </div>

      {/* 3-Column Board */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {BOARD_COLUMNS.map((col) => (
          <section
            key={col}
            className="flex min-h-[300px] flex-col rounded-2xl border border-slate-200 bg-white/80 p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900/60"
            aria-labelledby={`lane-${col}`}
          >
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <h2 id={`lane-${col}`} className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {COLUMN_LABELS[col]}
                </h2>
                <span className="rounded-full bg-[#e6f4f1] px-2 py-0.5 text-[11px] font-bold text-[#0d3b38] dark:bg-teal-950/70 dark:text-teal-300">
                  {byColumn[col].length}
                </span>
              </div>
              {canManage ? (
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void addNote(col)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                >
                  <Plus className="h-3 w-3" />
                  Add note
                </button>
              ) : null}
            </div>
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto">
              {byColumn[col].length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
                  {hasFilters ? "No matching notes" : "No notes yet"}
                </p>
              ) : (
                byColumn[col].map((note) => (
                  <TeamNoteCard
                    key={note.id}
                    note={note}
                    canEditNote={resolveCanEdit(note)}
                    onUpdated={handleUpdated}
                    onDeleted={handleDeleted}
                  />
                ))
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

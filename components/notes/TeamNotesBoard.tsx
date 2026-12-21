"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Lock, Pin, Trash2, Users } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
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
  yellow: "bg-amber-50/70 border-amber-200 dark:bg-amber-950/20 dark:border-amber-900/50",
  blue: "bg-sky-50/70 border-sky-200 dark:bg-sky-950/20 dark:border-sky-900/50",
  green: "bg-emerald-50/70 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-900/50",
  pink: "bg-rose-50/70 border-rose-200 dark:bg-rose-950/20 dark:border-rose-900/50",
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
};

type NotesResponse = { notes: TeamNoteDto[] };

function TeamNoteCard({
  note,
  canManage,
  onUpdated,
  onDeleted,
}: {
  note: TeamNoteDto;
  canManage: boolean;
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
  const sourceLinks = [...new Set(note.content.match(/(?:\/jobs\/\d+|\/candidates\/\d+(?:\?application=\d+)?|\/pipeline\?application=\d+)(?![\w/])/g) ?? [])];

  useEffect(() => {
    if (!dirtyRef.current) {
      setContent(note.content);
      latestContentRef.current = note.content;
    }
  }, [note.content]);

  const flushSave = useCallback(
    async (next: string) => {
      if (!canManage) return;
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
    [canManage, note.id, onUpdated]
  );

  function scheduleSave(next: string) {
    latestContentRef.current = next;
    dirtyRef.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave(next), 450);
  }

  useEffect(() => {
    const noteId = note.id;
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (canManage && dirtyRef.current) {
        void fetch(`${TEAM_NOTES_API_PATH}/${noteId}`, {
          method: "PATCH",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: latestContentRef.current }),
        }).catch(() => {});
      }
    };
  }, [canManage, note.id]);

  async function patch(p: Record<string, unknown>) {
    if (!canManage) return;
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
    if (!canManage) return;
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
        "rounded-xl border p-3 shadow-sm",
        CARD_BG[note.color] ?? CARD_BG.yellow,
        note.is_pinned ? "ring-2 ring-indigo-300/60 dark:ring-indigo-600/50" : "",
      ].join(" ")}
    >
      {saveError && <p role="alert" className="mb-2 text-xs text-red-700">{saveError} <button type="button" className="underline" onClick={() => void flushSave(content)}>Retry save</button></p>}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{note.author_name}</span>
        <time className="text-[10px] text-slate-500 dark:text-slate-400" dateTime={note.updated_at} title="Last updated">
          {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(note.updated_at))}
        </time>
        <select
          className="ml-auto max-w-[140px] rounded-lg border border-slate-200 bg-white py-0.5 pl-1.5 pr-6 text-[11px] dark:border-slate-600 dark:bg-slate-800"
          disabled={!canManage}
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
        className="mb-2 min-h-[72px] w-full resize-y rounded-lg border border-slate-100 bg-slate-50/80 px-2 py-1.5 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950/50 dark:text-slate-100"
        disabled={!canManage}
        value={content}
        placeholder="Write a follow-up…"
        onChange={(e) => {
          const v = e.target.value;
          setContent(v);
          scheduleSave(v);
        }}
        onBlur={() => {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          if (content !== note.content) void flushSave(content);
        }}
      />
      {sourceLinks.length > 0 && <div className="mb-2 flex flex-wrap gap-2">
        {sourceLinks.map(path => <a key={path} href={path} className="text-xs text-[var(--ats-primary)] underline">
          {path.startsWith("/jobs/") ? "Job" : path.startsWith("/candidates/") ? "Candidate" : "Application"} {path.match(/\d+$/)?.[0]}
        </a>)}
      </div>}
      <div className="flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 dark:border-slate-700">
        <div className="flex gap-0.5">
          {STICKY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              disabled={!canManage}
              aria-label={`Color ${c}`}
              className={[
                "h-5 w-5 rounded-full border-2",
                COLOR_DOT[c],
                note.color === c ? "ring-2 ring-indigo-500" : "opacity-80 hover:opacity-100",
              ].join(" ")}
              onClick={() => {
                if (canManage && c !== note.color) void patch({ color: c });
              }}
            />
          ))}
        </div>
        <button
          type="button"
          disabled={!canManage}
          aria-label={note.visibility === "private" ? "Make team note" : "Make private note"}
          title={note.visibility === "private" ? "Private note (click to share with team)" : "Team note (click to make private)"}
          className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => void patch({ visibility: note.visibility === "private" ? "team" : "private" })}
        >
          {note.visibility === "private" ? <Lock className="h-3 w-3" /> : <Users className="h-3 w-3" />}
          {note.visibility === "private" ? "Private" : "Team"}
        </button>
        <button
          type="button"
          disabled={!canManage}
          aria-label={note.is_pinned ? "Unpin" : "Pin"}
          className="rounded p-1 text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => void patch({ is_pinned: !note.is_pinned })}
        >
          <Pin className={`h-4 w-4 ${note.is_pinned ? "text-indigo-600" : ""}`} />
        </button>
        {confirmDelete ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!canManage}
              onClick={() => void handleDelete()}
              className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!canManage}
            aria-label="Delete"
            className="rounded p-1 text-slate-600 hover:bg-rose-50 hover:text-rose-700 dark:text-slate-300 dark:hover:bg-rose-950/40"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        {saving ? <span className="text-[10px] text-slate-400">Saving…</span> : null}
      </div>
    </div>
  );
}

export default function TeamNotesBoard({ canManage }: { canManage: boolean }) {
  const { data, error, isLoading, mutate } = useSWR<NotesResponse>(TEAM_NOTES_API_PATH, dashboardFetcher, {
    revalidateOnFocus: true,
  });
  const [boardError, setBoardError] = useState<string | null>(null);

  const notes = useMemo(() => data?.notes ?? [], [data?.notes]);

  const byColumn = useMemo(() => {
    const m: Record<BoardColumn, TeamNoteDto[]> = {
      follow_up: [],
      team_sync: [],
      done: [],
    };
    for (const n of notes) {
      const col = BOARD_COLUMNS.includes(n.board_column as BoardColumn) ? (n.board_column as BoardColumn) : "follow_up";
      m[col].push(n);
    }
    return m;
  }, [notes]);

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

  async function addNote(column: BoardColumn) {
    if (!canManage) return;
    setBoardError(null);
    try {
      await apiFetchJson(TEAM_NOTES_API_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ board_column: column }),
      });
      await mutate();
    } catch (e) {
      setBoardError(e instanceof ApiError ? e.message : "Could not add note");
    }
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
        {(error as Error)?.message || "Could not load notes"}
        <button type="button" className="ml-2 underline" onClick={() => void mutate()}>Retry</button>
      </div>
    );
  }

  if (isLoading && !data) {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {BOARD_COLUMNS.map((col) => (
          <div key={col} className="min-h-[280px] rounded-2xl border border-slate-200/90 bg-slate-50/50 p-3 space-y-3">
            <div className="h-5 w-24 animate-pulse rounded bg-slate-200" />
            <div className="h-28 animate-pulse rounded-xl bg-white border border-slate-200" />
            <div className="h-28 animate-pulse rounded-xl bg-white border border-slate-200" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {boardError ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
          {boardError}
        </div>
      ) : null}
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {BOARD_COLUMNS.map((col) => (
        <section
          key={col}
          className="flex min-h-[280px] flex-col rounded-2xl border border-slate-200/90 bg-slate-50/50 p-3 dark:border-slate-700 dark:bg-slate-900/40"
          aria-labelledby={`lane-${col}`}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id={`lane-${col}`} className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {COLUMN_LABELS[col]}
            </h2>
            <button
              type="button"
              disabled={!canManage}
              onClick={() => void addNote(col)}
              className={UI.secondaryButton + " py-1.5 text-xs"}
            >
              Add note
            </button>
          </div>
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto">
            {byColumn[col].length === 0 ? (
              <p className="text-center text-xs text-slate-400 dark:text-slate-500">No notes yet</p>
            ) : (
              byColumn[col].map((note) => (
                <TeamNoteCard
                  key={note.id}
                  note={note}
                  canManage={canManage}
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

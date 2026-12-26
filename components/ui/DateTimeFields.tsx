"use client";

import * as Popover from "@radix-ui/react-popover";
import { addDays, endOfMonth, format, isValid, parse, startOfMonth, subDays, subMonths } from "date-fns";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DayPicker, type DateRange } from "react-day-picker";
import "react-day-picker/style.css";
import { UI } from "@/lib/ui";
import { ATS_TIMEZONE_LABEL } from "@/lib/timezones";
import { normalizeDateInput, normalizeTimeInput } from "@/lib/dateTimeInput";
import type { DateRangeValue } from "@/lib/uiTypes";

function fromIsoDate(value?: string | null) {
  if (!value) return undefined;
  const result = parse(value.slice(0, 10), "yyyy-MM-dd", new Date());
  return isValid(result) ? result : undefined;
}

function toIsoDate(value?: Date) {
  return value && isValid(value) ? format(value, "yyyy-MM-dd") : "";
}

function displayDate(value?: string | null) {
  const date = fromIsoDate(value);
  return date ? format(date, "dd MMM yyyy") : "";
}

type CommonProps = { className?: string; disabled?: boolean; required?: boolean; id?: string; "aria-label"?: string };
type FieldVariant = "default" | "dark";
const darkFieldClass = "border-[#3a4660] bg-[#0b1223] text-slate-100 placeholder:text-slate-500 hover:border-[#52617f] focus:border-teal-400 focus:ring-teal-400/15";

export function DatePicker({
  value,
  defaultValue,
  onChange,
  placeholder = "Select date",
  min,
  max,
  className = "",
  disabled,
  required,
  id,
  name,
  variant = "default",
  "aria-label": ariaLabel,
}: CommonProps & {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  min?: string;
  max?: string;
  name?: string;
  variant?: FieldVariant;
}) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState(defaultValue ?? "");
  const effectiveValue = isControlled ? value : internalValue;

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => {
    const date = fromIsoDate(effectiveValue);
    return date ? format(date, "dd-MM-yyyy") : "";
  });
  const focusedRef = useRef(false);
  const generatedId = useId();
  const selected = fromIsoDate(effectiveValue);
  const minDate = fromIsoDate(min);
  const maxDate = fromIsoDate(max);
  const disabledMatcher = [minDate ? { before: minDate } : null, maxDate ? { after: maxDate } : null].filter(Boolean) as Array<{ before: Date } | { after: Date }>;
  const normalizedDraft = normalizeDateInput(draft);
  const validDate = (date: Date) => (!minDate || date >= minDate) && (!maxDate || date <= maxDate);

  const currentDay = new Date();
  currentDay.setHours(0, 0, 0, 0);
  const presets = [
    { label: "Today", date: currentDay },
    { label: "Tomorrow", date: addDays(currentDay, 1) },
    { label: "+7d", date: addDays(currentDay, 7) },
    { label: "+30d", date: addDays(currentDay, 30) },
  ];

  useEffect(() => {
    const date = fromIsoDate(effectiveValue);
    if (!focusedRef.current) setDraft(date ? format(date, "dd-MM-yyyy") : "");
  }, [effectiveValue]);

  function emitChange(nextIso: string) {
    if (!isControlled) setInternalValue(nextIso);
    onChange?.(nextIso);
  }

  function selectDate(date?: Date) {
    emitChange(toIsoDate(date));
    setDraft(date ? format(date, "dd-MM-yyyy") : "");
    setOpen(false);
  }

  function commitDate(next: string) {
    const normalized = normalizeDateInput(next);
    if (normalized === null) {
      if (!name && !required) emitChange("");
      return;
    }
    const parsed = fromIsoDate(normalized);
    if (parsed && !validDate(parsed)) {
      emitChange("");
      return;
    }
    emitChange(normalized);
    setDraft(parsed ? format(parsed, "dd-MM-yyyy") : "");
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div className={`relative ${className}`}>
          {name && <input type="hidden" name={name} value={normalizedDraft ?? effectiveValue} />}
          <input
            id={id ?? generatedId}
            type="text"
            inputMode="numeric"
            value={draft}
            disabled={disabled}
            required={required}
            aria-label={ariaLabel ?? placeholder}
            aria-invalid={Boolean(draft && normalizedDraft === null)}
            placeholder="DD-MM-YYYY"
            onFocus={() => { focusedRef.current = true; }}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => { focusedRef.current = false; commitDate(draft); }}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
            className={`${UI.input} pr-11 ${variant === "dark" ? darkFieldClass : ""}`}
          />
          <Popover.Trigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Open ${ariaLabel ?? placeholder} calendar`}
              className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--ats-primary)] hover:bg-[var(--ats-bg-panel-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ats-primary)]"
            >
              <CalendarDays className="h-4 w-4" />
            </button>
          </Popover.Trigger>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          data-ats-dialog-popover
          className="ats-calendar-popover"
          sideOffset={6}
          align="start"
          collisionPadding={12}
          onEscapeKeyDown={(event) => {
            event.stopPropagation();
            setOpen(false);
          }}
        >
          <div className="mb-2 flex items-center justify-between border-b border-[var(--ats-border)] pb-2 text-[11px]">
            <span className="font-semibold text-[var(--ats-text)]">
              {selected ? format(selected, "EEE, dd MMM yyyy") : placeholder}
            </span>
            <span className="rounded bg-[var(--ats-bg-panel-strong)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ats-text-muted)]">
              {ATS_TIMEZONE_LABEL}
            </span>
          </div>
          <DayPicker
            className="ats-calendar"
            mode="single"
            weekStartsOn={1}
            selected={selected}
            defaultMonth={selected}
            onSelect={selectDate}
            disabled={disabledMatcher.length ? disabledMatcher : undefined}
            captionLayout="dropdown"
            startMonth={minDate ?? new Date(1950, 0)}
            endMonth={maxDate ?? new Date(Math.max(currentDay.getFullYear() + 10, selected?.getFullYear() ?? 0, minDate?.getFullYear() ?? 0), 11)}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-[var(--ats-border)] pt-2">
            <div className="flex flex-wrap gap-1">
              {presets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={!validDate(preset.date)}
                  className="rounded-lg border border-[var(--ats-border)] px-2 py-1 text-[11px] font-semibold text-[var(--ats-primary)] hover:bg-[var(--ats-bg-panel-strong)] disabled:opacity-35"
                  onClick={() => selectDate(preset.date)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {effectiveValue && !required ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[var(--ats-text-muted)] hover:bg-[var(--ats-bg-panel-strong)]"
                onClick={() => selectDate()}
              >
                <X className="h-3 w-3" />Clear
              </button>
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DateRangePicker({ value, onChange, placeholder = "Select date range", className = "" }: CommonProps & { value: DateRangeValue; onChange: (value: DateRangeValue) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const selected: DateRange | undefined = value.from || value.to ? { from: fromIsoDate(value.from), to: fromIsoDate(value.to) } : undefined;
  const label = value.from ? `${displayDate(value.from)}${value.to ? ` – ${displayDate(value.to)}` : ""}` : placeholder;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const quickRanges: Array<{ label: string; range: DateRangeValue }> = [
    { label: "Today", range: { from: toIsoDate(today), to: toIsoDate(today) } },
    { label: "Last 7d", range: { from: toIsoDate(subDays(today, 6)), to: toIsoDate(today) } },
    { label: "Last 30d", range: { from: toIsoDate(subDays(today, 29)), to: toIsoDate(today) } },
    { label: "This month", range: { from: toIsoDate(startOfMonth(today)), to: toIsoDate(endOfMonth(today)) } },
    { label: "Last month", range: { from: toIsoDate(startOfMonth(subMonths(today, 1))), to: toIsoDate(endOfMonth(subMonths(today, 1))) } },
  ];

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={`${UI.input} flex items-center justify-between gap-3 text-left ${!value.from ? "text-[var(--ats-text-soft)]" : ""} ${className}`}>
          <span className="flex items-center gap-2 truncate"><CalendarDays className="h-4 w-4 shrink-0 text-[var(--ats-primary)]" />{label}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ats-text-soft)]" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-ats-dialog-popover className="ats-calendar-popover" sideOffset={6} align="start" collisionPadding={12}>
          <div className="mb-2 flex flex-wrap gap-1 border-b border-[var(--ats-border)] pb-2">
            {quickRanges.map((item) => (
              <button
                key={item.label}
                type="button"
                className="rounded-lg border border-[var(--ats-border)] px-2 py-1 text-[11px] font-semibold text-[var(--ats-text-muted)] hover:border-[var(--ats-primary)] hover:text-[var(--ats-primary)]"
                onClick={() => { onChange(item.range); setOpen(false); }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <DayPicker
            className="ats-calendar"
            mode="range"
            weekStartsOn={1}
            selected={selected}
            onSelect={(range) => onChange({ from: toIsoDate(range?.from), to: toIsoDate(range?.to) })}
            captionLayout="dropdown"
          />
          <div className="mt-2 flex items-center justify-between border-t border-[var(--ats-border)] pt-2">
            <button type="button" className="rounded-lg px-2 py-1.5 text-xs text-[var(--ats-text-muted)] hover:bg-[var(--ats-bg-panel-strong)]" onClick={() => { onChange({ from: "", to: "" }); setOpen(false); }}>
              <X className="mr-1 inline h-3.5 w-3.5" />Clear
            </button>
            <button type="button" className="rounded-lg bg-[var(--ats-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90" onClick={() => setOpen(false)}>
              <Check className="mr-1 inline h-3.5 w-3.5" />Apply
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const TIME_OPTIONS = Array.from({ length: 96 }, (_, index) => {
  const hours = Math.floor(index / 4);
  const minutes = (index % 4) * 15;
  const value = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  const label = format(new Date(2020, 0, 1, hours, minutes), "hh:mm a");
  return { value, label };
});

const POPULAR_TIMES = ["09:30", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:30", "19:00"];

export function TimePicker({ value, onChange, placeholder = "Select time", className = "", disabled, showTimezone = true, variant = "default" }: CommonProps & { value: string; onChange: (value: string) => void; placeholder?: string; showTimezone?: boolean; variant?: FieldVariant }) {
  const [open, setOpen] = useState(false);
  const displayValue = TIME_OPTIONS.find((option) => option.value === value)?.label ?? value;
  const [draft, setDraft] = useState(displayValue);
  const focusedRef = useRef(false);
  useEffect(() => { if (!focusedRef.current) setDraft(displayValue); }, [displayValue]);

  function commitTime(next: string) {
    const normalized = normalizeTimeInput(next);
    if (normalized === null) { onChange(""); return; }
    onChange(normalized);
    setDraft(TIME_OPTIONS.find((option) => option.value === normalized)?.label ?? normalized);
  }

  function pickSlot(slotValue: string) {
    onChange(slotValue);
    setDraft(TIME_OPTIONS.find((option) => option.value === slotValue)?.label ?? slotValue);
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div className={`relative ${className}`}>
          <Popover.Trigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label="Open time selector"
              className="absolute left-1.5 top-1/2 z-10 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--ats-primary)] hover:bg-[var(--ats-bg-panel-strong)]"
            >
              <Clock3 className="h-4 w-4" />
            </button>
          </Popover.Trigger>
          <input
            type="text"
            inputMode="numeric"
            value={draft}
            disabled={disabled}
            placeholder={placeholder}
            aria-invalid={Boolean(draft && normalizeTimeInput(draft) === null)}
            onFocus={() => { focusedRef.current = true; }}
            onChange={(event) => {
              const raw = event.target.value;
              setDraft(raw);
              const option = TIME_OPTIONS.find((item) => item.label.toLowerCase() === raw.toLowerCase() || item.value === raw);
              if (option) onChange(option.value);
            }}
            onBlur={() => { focusedRef.current = false; commitTime(draft); }}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
            className={`${UI.input} pl-10 ${showTimezone ? "pr-14" : ""} ${variant === "dark" ? darkFieldClass : ""}`}
          />
          {showTimezone ? (
            <span className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] font-bold ${variant === "dark" ? "bg-slate-700 text-teal-300" : "bg-[var(--ats-bg-panel-strong)] text-[var(--ats-primary)]"}`}>
              {ATS_TIMEZONE_LABEL}
            </span>
          ) : null}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content data-ats-dialog-popover className="ats-calendar-popover !w-64" sideOffset={6} align="start" collisionPadding={12}>
          <div className="mb-2 text-[11px] font-semibold text-[var(--ats-text-muted)]">Quick slots ({ATS_TIMEZONE_LABEL})</div>
          <div className="mb-2 grid grid-cols-3 gap-1">
            {POPULAR_TIMES.map((slot) => {
              const lbl = TIME_OPTIONS.find((o) => o.value === slot)?.label ?? slot;
              const active = value === slot;
              return (
                <button
                  key={slot}
                  type="button"
                  onClick={() => pickSlot(slot)}
                  className={`rounded-lg px-1.5 py-1 text-[10px] font-semibold transition ${active ? "bg-[var(--ats-primary)] text-white" : "border border-[var(--ats-border)] text-[var(--ats-text)] hover:bg-[var(--ats-bg-panel-strong)]"}`}
                >
                  {lbl}
                </button>
              );
            })}
          </div>
          <div className="max-h-44 space-y-0.5 overflow-y-auto border-t border-[var(--ats-border)] pt-2">
            {TIME_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => pickSlot(option.value)}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${value === option.value ? "bg-[var(--ats-primary)] font-semibold text-white" : "text-[var(--ats-text)] hover:bg-[var(--ats-bg-panel-strong)]"}`}
              >
                <span>{option.label}</span>
                {value === option.value ? <Check className="h-3.5 w-3.5" /> : null}
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DateTimePicker({ value, onChange, className = "", disabled, variant = "default" }: CommonProps & { value: string; onChange: (value: string) => void; variant?: FieldVariant }) {
  const [date, time = ""] = value ? value.split("T") : ["", ""];
  return (
    <div className={`grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)] ${className}`}>
      <DatePicker value={date} onChange={(next) => onChange(next ? `${next}T${time || "09:00"}` : "")} disabled={disabled} variant={variant} />
      <TimePicker value={time.slice(0, 5)} onChange={(next) => onChange(date ? `${date}T${next}` : `${toIsoDate(new Date())}T${next}`)} disabled={disabled} variant={variant} />
    </div>
  );
}

export function MonthYearPicker({ value, onChange, className = "", id }: CommonProps & { value: string; onChange: (value: string) => void }) {
  const selected = fromIsoDate(value ? `${value}-01` : "");
  const now = new Date();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(selected?.getFullYear() ?? now.getFullYear());
  const years = useMemo(() => Array.from({ length: new Date().getFullYear() - 1989 }, (_, index) => 2000 + index), []);

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) setYear(selected?.getFullYear() ?? now.getFullYear());
      setOpen(next);
    }}>
      <Popover.Trigger asChild>
        <button id={id} type="button" className={`${UI.input} flex items-center justify-between gap-3 text-left ${className}`}>
          <span className="inline-flex items-center gap-2"><CalendarDays className="h-4 w-4 text-[var(--ats-primary)]" />{selected ? format(selected, "MMMM yyyy") : "Select month"}</span>
          <ChevronDown className="h-4 w-4 text-[var(--ats-text-muted)]" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-ats-dialog-popover className="ats-calendar-popover" sideOffset={6} align="start" collisionPadding={12}>
          <div className="mb-3 flex items-center gap-2">
            <button type="button" aria-label="Previous year" className={UI.secondaryButton} disabled={year <= 2000} onClick={() => setYear(year - 1)}><ChevronLeft className="h-4 w-4" /></button>
            <select aria-label="Year" className={UI.select} value={year} onChange={(event) => setYear(Number(event.target.value))}>
              {years.map((option) => <option key={option}>{option}</option>)}
            </select>
            <button type="button" aria-label="Next year" className={UI.secondaryButton} disabled={year >= years[years.length - 1]} onClick={() => setYear(year + 1)}><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: 12 }, (_, index) => {
              const date = new Date(year, index, 1);
              const month = format(date, "yyyy-MM");
              return (
                <button
                  key={month}
                  type="button"
                  aria-label={format(date, "MMMM yyyy")}
                  aria-pressed={value === month}
                  className={value === month ? UI.primaryButton : UI.secondaryButton}
                  onClick={() => { onChange(month); setOpen(false); }}
                >
                  {format(date, "MMM")}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

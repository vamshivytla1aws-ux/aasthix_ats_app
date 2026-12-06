"use client";
import React from "react";
import { UI } from "@/lib/ui";

export default function PayrollEmployeePicker({
  employees,
  value,
  onChange,
  fixed = false,
}: {
  employees: { id: number; full_name: string }[];
  value: string;
  onChange: (value: string) => void;
  fixed?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const root = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const id = React.useId();
  const selected = employees.find((e) => String(e.id) === value);
  React.useEffect(() => {
    if (open) input.current?.focus();
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  if (fixed)
    return (
      <div>
        <p className={UI.label}>Employee</p>
        <p className={UI.input}>{selected?.full_name || "Selected employee"}</p>
        <a className="text-sm underline" href="/hrms/ctc">
          Choose another employee in CTC Management
        </a>
      </div>
    );
  return (
    <div
      className="relative"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <p className={UI.label}>Employee</p>
      <button
        type="button"
        ref={trigger}
        role="combobox"
        aria-label="Employee"
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="listbox"
        className={UI.select + " text-left"}
        onClick={() => {
          setOpen((v) => !v);
          setSearch("");
        }}
      >
        {selected?.full_name || "Select employee"}
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-2 shadow-lg">
          <input
            ref={input}
            aria-label="Search employees"
            className={UI.input}
            placeholder="Type employee name"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div
            id={id}
            role="listbox"
            aria-label="Employees"
            className="mt-2 max-h-64 overflow-y-auto"
          >
            <button
              type="button"
              role="option"
              aria-selected={!value}
              className="block w-full rounded p-3 text-left hover:bg-[var(--ats-bg-subtle)]"
              onClick={() => {
                onChange("");
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              Select employee
            </button>
            {employees
              .filter((e) =>
                e.full_name.toLowerCase().includes(search.trim().toLowerCase()),
              )
              .map((e) => (
                <button
                  type="button"
                  key={e.id}
                  role="option"
                  aria-selected={String(e.id) === value}
                  className="block w-full rounded p-3 text-left hover:bg-[var(--ats-bg-subtle)]"
                  onClick={() => {
                    onChange(String(e.id));
                    setOpen(false);
                    trigger.current?.focus();
                  }}
                >
                  {e.full_name}
                </button>
              ))}
            {!employees.some((e) =>
              e.full_name.toLowerCase().includes(search.trim().toLowerCase()),
            ) && <p className="p-3 text-sm">No matching employees.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

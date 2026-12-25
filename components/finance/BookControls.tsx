"use client";
import React from "react";
import { UI } from "@/lib/ui";
import { DatePicker } from "@/components/ui/DateTimeFields";
import { normalizeDateInput } from "@/lib/dateTimeInput";
import type { readBooks } from "@/lib/finance/books";
export type Data = Required<Awaited<ReturnType<typeof readBooks>>> & {
  access: { owner: boolean; manage: boolean; post: boolean; lock: boolean };
};
export type Option = { value: string; label: string };
export type Field = {
  name: string;
  label: string;
  type?: "date" | "amount" | "select" | "checkbox" | "textarea";
  options?: Option[];
  value?: string;
  optional?: boolean;
};
export type Action = (body: Record<string, unknown>) => Promise<unknown>;
export const rupees = (amount: number | string) =>
  Number(Number(amount || 0) / 100).toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
  });
export const displayDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split("-").reverse().join("-") : date;
export function today() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"]
    .map((type) => parts.find((p) => p.type === type)!.value)
    .join("-");
}
export function paise(value: string) {
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(String(value || "").trim());
  if (!m)
    throw new Error("Enter amounts with up to two decimal places.");
  const sign = m[1] ? -1 : 1;
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  const amount = sign * (whole * 100 + frac);
  if (!Number.isSafeInteger(amount)) throw new Error("Amount is too large.");
  return amount === 0 ? 0 : amount;
}
export function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className={UI.card + " p-4 sm:p-5"} aria-label={title}>
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}
export function Table({
  headers,
  rows,
}: {
  headers: string[];
  rows: React.ReactNode[][];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <thead>
          <tr>
            {headers.map((header) => (
              <th
                className="whitespace-nowrap border-b border-[var(--ats-border)] p-2"
                key={header}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, column) => (
                  <td
                    key={column}
                    className="border-b border-[var(--ats-border)] p-2 align-top"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td
                className="p-3 text-[var(--ats-text-muted)]"
                colSpan={headers.length}
              >
                No records for this selection.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
export function Form({
  title,
  action,
  fields,
  base = {},
  enabled = true,
  onDone,
  submitLabel = "Save",
  children,
}: {
  title: string;
  action: Action;
  fields: Field[];
  base?: Record<string, unknown>;
  enabled?: boolean;
  onDone?: () => void;
  submitLabel?: string;
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  const key = React.useRef("");
  if (!key.current) key.current = crypto.randomUUID();
  return (
    <Card title={title}>
      <form
        onChange={() => {
          key.current = crypto.randomUUID();
          setError("");
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          const formEl = event.currentTarget;
          setBusy(true);
          setError("");
          try {
            const values = new FormData(formEl),
              body: Record<string, unknown> = {
                ...base,
                idempotencyKey: key.current,
              };
            for (const field of fields) {
              const raw = String(values.get(field.name) || "").trim();
              if (field.type === "checkbox")
                body[field.name] = values.has(field.name);
              else if (!raw && field.optional) continue;
              else if (field.type === "date") {
                if (!normalizeDateInput(raw))
                  throw new Error(
                    `Enter a valid ${field.label.toLowerCase()}.`,
                  );
                body[field.name] = raw;
              } else if (field.type === "amount") body[field.name] = paise(raw);
              else if (
                field.type === "select" &&
                (/Id$/.test(field.name) || field.name === "id")
              )
                body[field.name] = Number(raw);
              else body[field.name] = raw;
            }
            await action(body);
            formEl.reset();
            key.current = crypto.randomUUID();
            onDone?.();
          } catch (cause) {
            setError(
              cause instanceof Error ? cause.message : "Unable to save.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={!enabled || busy}>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((field) =>
              field.type === "date" ? (
                <FinanceDateField
                  key={field.name}
                  field={field}
                  disabled={!enabled || busy}
                  onChange={() => {
                    key.current = crypto.randomUUID();
                    setError("");
                  }}
                />
              ) : (
                <label className={UI.label} key={field.name}>
                  {field.label}
                  {field.type === "select" ? (
                    <select
                      name={field.name}
                      className={UI.select}
                      defaultValue={field.value || ""}
                      required={!field.optional}
                    >
                      <option value="">Choose one</option>
                      {field.options?.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : field.type === "textarea" ? (
                    <textarea
                      name={field.name}
                      className={UI.input}
                      defaultValue={field.value}
                      required={!field.optional}
                      maxLength={1000}
                    />
                  ) : field.type === "checkbox" ? (
                    <input
                      name={field.name}
                      type="checkbox"
                      defaultChecked={field.value === "true"}
                    />
                  ) : (
                    <input
                      name={field.name}
                      type="text"
                      inputMode={
                        field.type === "amount" ? "decimal" : undefined
                      }
                      className={UI.input}
                      defaultValue={field.value ?? ""}
                      required={!field.optional}
                      maxLength={field.type ? undefined : 250}
                    />
                  )}
                </label>
              ),
            )}
          </div>
          {children}
          <button
            className={UI.primaryButton + " mt-4"}
            disabled={!enabled || busy}
          >
            {busy ? "Saving…" : submitLabel}
          </button>
        </fieldset>
        {error && (
          <p role="alert" className="mt-3 text-sm text-rose-700 dark:text-rose-300">
            {error}
          </p>
        )}
      </form>
    </Card>
  );
}

function FinanceDateField({
  field,
  disabled,
  onChange,
}: {
  field: Field;
  disabled: boolean;
  onChange: () => void;
}) {
  const [value, setValue] = React.useState(field.value ?? today());
  const id = React.useId();
  return (
    <div>
      <label htmlFor={id} className={UI.label}>
        {field.label}
      </label>
      <DatePicker
        id={id}
        name={field.name}
        aria-label={field.label}
        value={value}
        required={!field.optional}
        disabled={disabled}
        onChange={(date) => {
          if (date !== value) onChange();
          setValue(date);
        }}
      />
    </div>
  );
}

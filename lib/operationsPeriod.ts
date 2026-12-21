import { atsIsoDate, kolkataLocalToUtcIso } from "@/lib/timezones";

export function operationsPeriod(params: URLSearchParams) {
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  const valid = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && atsIsoDate(Date.parse(day)) === day;
  if ((from && !valid(from)) || (to && !valid(to)) || (from && to && from > to)) return null;
  return { from, to };
}

export type OperationsPeriod = NonNullable<ReturnType<typeof operationsPeriod>>;

export function periodPredicate(column: string, period: OperationsPeriod, params: (string | number)[]) {
  const clauses: string[] = [];
  if (period.from) {
    params.push(kolkataLocalToUtcIso(period.from, "00:00")!);
    clauses.push(`${column} >= $${params.length}::timestamptz`);
  }
  if (period.to) {
    const start = Date.parse(kolkataLocalToUtcIso(period.to, "00:00")!);
    params.push(new Date(start + 86_400_000).toISOString());
    clauses.push(`${column} < $${params.length}::timestamptz`);
  }
  return clauses.length ? ` AND ${clauses.join(" AND ")}` : "";
}

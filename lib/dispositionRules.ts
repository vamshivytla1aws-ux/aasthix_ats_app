/** Pure rules — safe to import from client components. */

export function jobStatusRequiresDispositionReason(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "closed" || s === "filled" || s === "on hold";
}

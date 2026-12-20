"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";

export function useListSearchParam<T extends string>(key: string, defaultValue: T, options?: readonly T[]) {
  const raw = useSearchParams().get(key);
  const value = raw !== null && (!options || options.includes(raw as T)) ? raw as T : defaultValue;

  const setValue = useCallback((next: T) => {
    const url = new URL(window.location.href);
    if (next === defaultValue || !next) url.searchParams.delete(key);
    else url.searchParams.set(key, next);
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [key, defaultValue]);

  return [value, setValue] as const;
}

export function listDetailHref(listPath: "/jobs" | "/candidates", id: number, query: string) {
  return `${listPath}/${id}${query ? `?returnTo=${encodeURIComponent(`${listPath}?${query}`)}` : ""}`;
}

export function listReturnHref(listPath: "/jobs" | "/candidates", returnTo: string | null) {
  return returnTo?.startsWith(`${listPath}?`) ? returnTo : listPath;
}

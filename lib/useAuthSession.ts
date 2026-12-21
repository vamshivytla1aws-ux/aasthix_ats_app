"use client";

import useSWR from "swr";
import { apiFetchJson } from "@/lib/apiClient";

export type AuthSessionPayload = {
  user?: {
    id?: number;
    full_name?: string;
    email?: string;
    role?: string;
    created_at?: string | null;
  };
  permissions?: Record<string, boolean>;
};

const fetchSession = (url: string) =>
  apiFetchJson<AuthSessionPayload>(url, { redirectOnUnauthorized: false });

export function useAuthSession() {
  return useSWR<AuthSessionPayload>("/api/auth/me", fetchSession, {
    dedupingInterval: 30_000,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
}

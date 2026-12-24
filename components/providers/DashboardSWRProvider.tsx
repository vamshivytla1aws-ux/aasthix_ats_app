"use client";

import React from "react";
import { SWRConfig } from "swr";
import { ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";

export default function DashboardSWRProvider({ children }: { children: React.ReactNode }) {
  return (
    <SWRConfig
      value={{
        fetcher: dashboardFetcher,
        revalidateOnFocus: true,
        refreshWhenHidden: false,
        dedupingInterval: 3000,
        shouldRetryOnError: (err) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
            return false;
          }
          return true;
        },
        errorRetryCount: 2,
      }}
    >
      {children}
    </SWRConfig>
  );
}

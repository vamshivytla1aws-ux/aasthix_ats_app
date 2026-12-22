"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Bot } from "lucide-react";
import { CandidateLookup, endpoint, errorMessage, load, post, ReportView } from "@/components/recruitmentIntelligence/ReportViews";
import RecruitmentAdmin from "@/components/recruitmentIntelligence/RecruitmentAdmin";
import type { Period, Report } from "@/lib/recruitmentIntelligence/report";

export default function RecruitmentIntelligence() {
  const [period, setPeriod] = useState<Period>("today");
  const [tab, setTab] = useState("report");
  const [filters, setFilters] = useState("");
  const [alertError, setAlertError] = useState("");
  const [submission, setSubmission] = useState("");
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("submission");
    if (id) setSubmission(`Sheet #${id.slice(0, 100)}`);
  }, []);
  const { data, error, isLoading, mutate } = useSWR<{ report: Report; manage: boolean; alerts: { alert_key: string; alert_type: string; severity: string; source_no: string | null; client: string | null; acknowledged_at: string | null }[] }>(`${endpoint}?period=${period}${filters}`, load, { shouldRetryOnError: false });
  return <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-current/15 pb-4">
      <div><h1 className="flex items-center gap-2 text-2xl font-semibold"><Bot aria-hidden className="h-6 w-6"/> Recruitment Intelligence</h1>
        <p className="mt-1 text-sm opacity-75">Submissions, client feedback and follow-ups from the recruiting worksheet.</p></div>
      <Link className="rounded-lg border border-current/25 px-3 py-2 text-sm" href="/chat">Open Aasthix Chat</Link>
    </header>
    {data?.manage && <nav className="flex gap-2" aria-label="Recruitment Intelligence sections">
      {[["report", "Reports"], ["settings", "Bot management"]].map(([key, name]) =>
        <button type="button" key={key} onClick={() => setTab(key)} aria-pressed={tab === key}
          className="rounded-lg border border-current/25 px-3 py-2 text-sm aria-pressed:font-bold">{name}</button>)}
    </nav>}
    {tab === "settings" && data?.manage ? <RecruitmentAdmin/> : <div className="space-y-4">
      <label className="flex items-center gap-2 text-sm">Reporting period
        <select value={period} onChange={e => setPeriod(e.target.value as Period)} className="rounded-lg border border-current/25 bg-transparent p-2">
          <option value="today">Today</option><option value="week">This week</option><option value="previous_week">Previous week</option>
          <option value="month">This month</option><option value="previous_month">Previous month</option>
        </select>
      </label>
      <form className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7" onSubmit={e => {
        e.preventDefault();
        const values = Array.from(new FormData(e.currentTarget).entries()).filter(([, value]) => String(value).trim());
        setFilters(values.length ? "&" + new URLSearchParams(values.map(([key, value]) => [key,String(value)])).toString() : "");
      }} onReset={() => setFilters("")}>
        {["from", "to", "recruiter", "client", "role", "stage"].map(name => <label key={name} className="text-sm capitalize">
          {name}<input name={name} type={name === "from" || name === "to" ? "date" : "text"} maxLength={100}
            className="mt-1 w-full min-w-0 rounded-lg border border-current/25 bg-transparent p-2"/>
        </label>)}
        <div className="flex items-end gap-2 text-sm"><button className="rounded-lg border border-current/25 p-2">Apply</button>
          <button type="reset" className="rounded-lg border border-current/25 p-2">Clear</button></div>
      </form>
      {isLoading && <p role="status">Loading the report…</p>}
      {error && <p role="alert">{errorMessage(error)}</p>}
      {data && <><ReportView result={data.report} period={period} filters={filters}/><CandidateLookup key={submission} initialTerm={submission}/>
        {data.alerts.length > 0 && <details className="rounded-xl border border-current/15 p-3">
          <summary className="cursor-pointer font-semibold">Follow-up alerts ({data.alerts.length})</summary>
          {alertError && <p role="alert" className="mt-2 text-sm">{alertError}</p>}
          <ul className="mt-3 space-y-2 text-sm">{data.alerts.map(alert => <li key={alert.alert_key} className="flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-2">
            <span>{alert.alert_type} · {alert.severity}{alert.client ? ` · ${alert.client} · #${alert.source_no}` : ""}</span>
            {alert.acknowledged_at ? <span>Acknowledged</span> : <button type="button" className="rounded-lg border border-current/25 p-2"
              onClick={async () => {
                setAlertError("");
                try { await post({ action: "ack_alert", key: alert.alert_key }); await mutate(); }
                catch (error) { setAlertError(errorMessage(error)); }
              }}>Acknowledge</button>}
          </li>)}</ul>
        </details>}
      </>}
    </div>}
  </main>;
}

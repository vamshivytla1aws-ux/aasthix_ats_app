# Aasthix AI recruitment pilot

Recruitment Intelligence uses the ATS database and session permissions. Google Sheets is a read-only input. The recruitment worker uses BullMQ and the existing Redis connection. Group reports use the existing Chat message and realtime delivery paths. Windows Chat and Android Chat load the same hosted Chat page.

## Connect the anonymized worksheet

1. Copy the current recruiting worksheet into a dedicated Google spreadsheet. Preserve the headers, dates, permanent S.No values and relationships between rows. Replace names, contacts, and identifying free-text feedback with consistently fictional values before sharing.
2. Enable the Google Sheets API in the Google Cloud project. Use a dedicated service account and share the pilot file with its email as **Viewer**. Keep private worksheets in a separate file. Google authorizes access at spreadsheet level. The connector requests the Sheets read-only scope and reads just the selected tab. [Google Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes)
3. In the staging environment, apply numbered migration 0123 with the normal migration runner. Configure the web service and recruitment worker with the same database, Redis, and recruitment variables from the Railway example. Set the Google client email, private key, and a dedicated random identity secret (at least 32 characters) as private Railway variables. Save a copy of the identity secret with the environment's secret backups. Changing it invalidates historical contact matches.
4. Set **RECRUITMENT_BOT_ENABLED=true** in staging and keep **RECRUITMENT_CHAT_DELIVERY_ENABLED=false** initially. Start a worker service with the worker build image or an equivalent build that includes tsx. Use **npm run worker:recruitment** or set **APP_RUNTIME=recruitment-worker** with **npm start**. The worker ticks once a minute and attempts Sheet sync on the configured interval. The authenticated **POST /api/cron/recruitment-intelligence** endpoint can run the same tick when called with **CRON_SECRET**.
5. As workspace owner, go to **Chat → Aasthix AI → Dashboard → Bot management**. Enter the Sheet URL, tab, and header row. Select **Test connection and preview**. Adjust any mismatched headings and map each Sheet recruiter to the corresponding ATS user. Save the source. Use **Sync saved worksheet now** and inspect the sync history and review list before enabling scheduled sync.
6. Check counts after a first import, a sort, and one fictional feedback edit. An initial import establishes the baseline. Keep the existing S.No when editing status. Fix invalid or reused IDs in the Sheet after review, or reserve a new permanent S.No for a different submission. Acknowledging an item records review and the next successful sync resolves issues whose source was fixed. Missing rows remain in submission history. Owner-reviewed ATS links require a matching contact identifier, client and role.
7. Select separate test Chat groups under **Bot management → Chat report destinations**. Review each preview before enabling its destination. Check the schedule in IST. The defaults are weekday 09:00, 11:00, 13:00, 15:00, 17:00 and 18:30, Monday for the previous week and the first weekday for the previous month. Then enable the server delivery flag in the pilot worker. Management members need workspace-wide recruitment access. The recruiting group receives a notification with a link to each person's permitted report. Guest-enabled groups are excluded. A missed slot is retried within the hour when fresh data is available.
8. Use a paired set of recruiter and owner test logins to check private Chat, exports, group delivery, access changes and the native clients. A new group member or a member's permission change clears previous bot report text from Chat history. The delivery ledger keeps the send record.

## Feedback classification and data handling

Leave **RECRUITMENT_FEEDBACK_AI_ENABLED=false** for the initial pilot. Clear status phrases use deterministic rules. Ambiguous feedback appears under **Sync issues and feedback review**. To enable advisory AI classification, approve the provider for the anonymized pilot and configure the existing server-side **OPENAI_API_KEY** and optionally **RECRUITMENT_OPENAI_MODEL**. Review suggestions before counting a status as confirmed. AI failures leave the feedback in review and preserve reporting.

Candidate contact fields are stored as keyed identifiers. Candidate names and redacted feedback are retained in the restricted database, so the worksheet used for the pilot still needs anonymization. Sheet analytics and ATS assignments are shown separately. The report distinguishes original submission dates, observed changes and current pipeline status. A Sheet date-only record has no verified time of day. Current feedback follow-up due dates are estimates from recorded dates and the configured threshold.

## Multi-turn Chat AI, runtime flags & Daily Activity Sheet

1. Apply numbered migrations `0123` through `0126` (the startup runner applies them automatically). Migration `0126` adds mention phase/error tracking, persisted multi-turn `recruitment_chat_turns` (`assistant_reply`, `sources`, `entity_context`, `conversation_id`), `application_stage_history`, and the previously missing `activity_timeline` table.
2. Required environment variables for full natural-language Q&A across all 6 boards:
   - `RECRUITMENT_BOT_ENABLED=true`
   - `RECRUITMENT_CHAT_DELIVERY_ENABLED=true`
   - `RECRUITMENT_CHAT_AI_ENABLED=true`
   - `OPENAI_API_KEY=<key>`
   - `RECRUITMENT_CHAT_OPENAI_MODEL=gpt-5.6-luna` (optional override; `withCostControlledModel()` disables reasoning latency for GPT-5.x models)
   - `RECRUITMENT_CHAT_TIMEOUT_MS=25000` (optional; 5,000–45,000 ms)
   - `RECRUITMENT_INLINE_FALLBACK=true` (default; answers `@Aasthix AI` promptly even when Redis or a dedicated `recruitment-worker` service is not running; set `false` for worker-only deployments)
3. To run the dedicated Railway worker alongside the web service, deploy a service whose `APP_RUNTIME` / name includes both `worker` and `recruitment` (or start command `npm run worker:recruitment`) with the same `DATABASE_URL` and `REDIS_URL`. Check **Recruitment Intelligence → Bot management → Bot runtime health** to confirm flags, model, Redis, Google Sheet, and stuck/failed counts.
4. **Group triggers**: To eliminate noisy `"unanswered"` notices on ordinary team chat, group chats trigger Aasthix AI only on explicit **`@Aasthix AI` mentions**, **replies directly to an Aasthix AI message**, or exact unambiguous board commands (`How many open jobs?`, `Who has interviews today?`).
5. **Recruiter Daily Activities Sheet**:
   - In **Recruitment Intelligence → Bot management → Recruiter daily activities Sheet**, download the ready-to-import **Sheet template CSV** (matches all 13 `sheet.ts` columns) and review the recommended dropdown values for `Client Feedback`.
   - Use **Export activity CSV** for auto-computed per-recruiter daily metrics (candidates added, submissions, stage moves from `application_stage_history`, screening sent, interviews scheduled/completed, selected, emails sent).
   - Optionally set `RECRUITMENT_GOOGLE_WRITE_ENABLED=true` and share the spreadsheet with the service account email as **Editor** to push an idempotent `Daily Activity Summary` tab directly to Google Sheets.

## Hourly Sheet Updates (09:00 AM – 09:00 PM IST, Mon–Fri)

1. Migration `0127_hourly_sheet_updates.sql` creates `recruitment_hourly_schedule` (default: `enabled = true`, `start_hour = 9`, `end_hour = 21`, `weekdays_only = true`, `skip_if_no_change = true`, `send_to_recruiting = true`, `include_ats_delta = false`, `excluded_dates = '{}'`), disables legacy `pulse-1..4`, and aligns `eod` to `21:00` so there are zero duplicate messages.
2. Behavior:
   - **09:00 IST** (`morning`): Morning Sheet kickoff (always posts on working days).
   - **10:00–20:00 IST** (`hourly:HH`): 1-hour delta (new submissions + status transitions) with exact top-of-hour IST windows; skipped if `skip_if_no_change` is enabled and both counts are `0`.
   - **21:00 IST** (`eod`): End-of-day Sheet summary (always posts on working days).
   - **Saturday, Sunday & `excluded_dates`**: Zero messages posted.
   - **Scoped Recruiting groups**: If any member lacks workspace-wide access, hourly updates send a neutral activity-change ping instead of restricted client/recruiter totals.
   - **Idempotency**: Each slot uses `schedule:<audience>:<conversation_id>:<day>:<slot>` so retries/multiple ticks never duplicate a post. Missed ticks catch up until minute `49` (stops at `:50` to avoid colliding with the next hour).
3. Configure, preview, or pause in **Recruitment Intelligence → Bot management → Hourly Sheet updates (Mon–Fri, IST)**.

## Pilot rollback

Turn off the delivery flag and pause the recruitment worker. Turn off the bot feature flag in the web service if needed. The tables and audit history can be kept for investigation or rollback. Revoke the service account's file access after ending the pilot. Full source replacement requires a separate environment because the first source's history and stable identifiers are retained together.

## Pilot boundaries

- Management and recruiting groups are separately approved. Candidate details and recruiting work are opened privately. Group mentions return a scoped summary. Candidate lookup is private.
- Candidate lookup shows the authorized Sheet and ATS matches separately, with Sheet feedback history and available ATS interview and JD match evidence. Use the ATS candidate profile for its existing resume workflow.
- The first release excludes revenue forecasts and inferred dates from free text. Assignment records do not establish individual editing activity or hours worked.

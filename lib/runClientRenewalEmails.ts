import { query } from "@/lib/db";
import { sendClientAgreementRenewalEmail } from "@/lib/clientRenewalEmail";

function formatEndDate(iso: string): string {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

function isEmailProviderConfigured(): boolean {
  const hasResend = Boolean(
    process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim()
  );
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_PORT?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
  return hasResend || hasSmtp;
}

/**
 * Finds clients whose agreement is within the renewal notice window (inclusive of end date),
 * sends one email per (client, agreement_end_date) to CLIENT_RENEWAL_NOTIFY_EMAIL.
 * Skips cleanly if CLIENT_RENEWAL_NOTIFY_EMAIL or email provider env vars are not configured.
 */
export async function runClientRenewalEmails(): Promise<{
  due: number;
  sent: number;
  skipped?: boolean;
  reason?: string;
}> {
  const notifyTo = String(process.env.CLIENT_RENEWAL_NOTIFY_EMAIL || "").trim();
  if (!notifyTo) {
    return { due: 0, sent: 0, skipped: true, reason: "notify_email_not_configured" };
  }

  if (!isEmailProviderConfigured()) {
    return { due: 0, sent: 0, skipped: true, reason: "email_not_configured" };
  }

  const due = await query(
    `
    SELECT
      v.id AS client_id,
      v.name AS client_name,
      v.agreement_end_date::text AS agreement_end_date,
      COALESCE(v.renewal_notice_days, 30)::int AS notice_days,
      GREATEST(0, (v.agreement_end_date::date - CURRENT_DATE))::int AS days_left
    FROM vendors v
    WHERE v.agreement_end_date IS NOT NULL
      AND COALESCE(v.agreement_enabled, v.invoice_agreement, FALSE) = TRUE
      AND CURRENT_DATE <= v.agreement_end_date::date
      AND CURRENT_DATE >= (
        v.agreement_end_date::date
        - (COALESCE(v.renewal_notice_days, 30) * INTERVAL '1 day')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM client_renewal_email_sent s
        WHERE s.client_id = v.id
          AND s.agreement_end_date = v.agreement_end_date::date
      )
    ORDER BY v.agreement_end_date ASC, v.id ASC
    `
  );

  let sent = 0;
  for (const row of due.rows as Array<{
    client_id: string | number;
    client_name: string;
    agreement_end_date: string;
    notice_days: number;
    days_left: number;
  }>) {
    const r = await sendClientAgreementRenewalEmail({
      to: notifyTo,
      clientName: row.client_name,
      agreementEndDate: formatEndDate(row.agreement_end_date),
      daysLeft: row.days_left,
      renewalNoticeDays: row.notice_days,
    });
    if (!r.sent) {
      console.warn("[client-renewal-emails] send failed:", row.client_name, r.reason);
      continue;
    }
    await query(
      `
      INSERT INTO client_renewal_email_sent (client_id, agreement_end_date)
      VALUES ($1, $2::date)
      ON CONFLICT (client_id, agreement_end_date) DO NOTHING
      `,
      [Number(row.client_id), row.agreement_end_date]
    );
    sent += 1;
  }

  return { due: due.rowCount || 0, sent };
}

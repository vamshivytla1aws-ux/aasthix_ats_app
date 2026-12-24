import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { canSeeAllClients } from "@/lib/clients/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const auth = await requirePermission("vendors.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const seeAll = canSeeAllClients(user);

    const due = await query(
      `
      SELECT
        v.id AS client_id,
        v.name AS client_name,
        to_char(v.agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date,
        COALESCE(v.renewal_notice_days, 30)::int AS notice_days,
        (v.agreement_end_date::date - CURRENT_DATE)::int AS days_left
      FROM vendors v
      WHERE ${seeAll ? "TRUE" : "v.created_by_user_id = $1"}
        AND COALESCE(v.agreement_enabled, v.invoice_agreement, FALSE) = TRUE
        AND v.agreement_end_date IS NOT NULL
        AND CURRENT_DATE >= (v.agreement_end_date::date - (COALESCE(v.renewal_notice_days, 30) * INTERVAL '1 day'))
      ORDER BY v.agreement_end_date ASC, v.id ASC
      `,
      seeAll ? [] : [user.user_id]
    );

    let created = 0;
    for (const row of due.rows as Array<{
      client_id: number;
      client_name: string;
      agreement_end_date: string;
      notice_days: number;
      days_left: number;
    }>) {
      const daysLeft = Number(row.days_left);
      const msg =
        daysLeft < 0
          ? `Client agreement expired ${Math.abs(daysLeft)} day(s) ago: ${row.client_name} (Expired: ${row.agreement_end_date})`
          : daysLeft === 0
            ? `Client agreement expires today: ${row.client_name} (Expiry: ${row.agreement_end_date})`
            : `Client agreement expiring in ${daysLeft} day(s): ${row.client_name} (Expiry: ${row.agreement_end_date})`;
      const ins = await query(
        `
        INSERT INTO client_renewal_alerts (user_id, client_id, agreement_end_date, notice_days, message, status)
        VALUES ($1, $2, $3::date, $4, $5, 'unread')
        ON CONFLICT (user_id, client_id, agreement_end_date) DO NOTHING
        RETURNING id
        `,
        [user.user_id, row.client_id, row.agreement_end_date, row.notice_days, msg]
      );
      created += ins.rowCount || 0;
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "client.renewal_alerts.run",
      metadata: { scanned: due.rowCount || 0, created },
    });

    return NextResponse.json({ ok: true, scanned: due.rowCount || 0, created });
  } catch (error) {
    console.error("Error generating client renewal alerts", error);
    return NextResponse.json({ error: "Failed to generate renewal alerts" }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { atsIsoDate } from "@/lib/timezones";
import { canEditClient } from "@/lib/clients/access";
import { computeAgreementStatus, validateClientPayload } from "@/lib/clients/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ContactRow = {
  id: number;
  client_id: number;
  name: string;
  email: string | null;
  phone: string | null;
  designation: string | null;
  created_at: string;
};

type FeeAggRow = {
  client_id: number | string;
  paid_fees_inr: number | string;
  pending_fees_inr: number | string;
  draft_fees_inr: number | string;
};

async function getContactsByClient(): Promise<Map<number, ContactRow[]>> {
  const contactsRes = await query(
    `SELECT c.id, c.client_id, c.name, c.email, c.phone, c.designation, c.created_at
     FROM client_contacts c
     ORDER BY c.created_at ASC, c.id ASC`
  );
  const map = new Map<number, ContactRow[]>();
  for (const row of contactsRes.rows as ContactRow[]) {
    const key = Number(row.client_id);
    const list = map.get(key) || [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

async function getFeeTotalsByClient(): Promise<Map<number, { paid: number; pending: number; draft: number }>> {
  const map = new Map<number, { paid: number; pending: number; draft: number }>();
  try {
    const res = await query(
      `SELECT
         client_id,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_inr ELSE 0 END), 0)::float8 AS paid_fees_inr,
         COALESCE(SUM(CASE WHEN status = 'invoiced' THEN amount_inr ELSE 0 END), 0)::float8 AS pending_fees_inr,
         COALESCE(SUM(CASE WHEN status = 'draft' THEN amount_inr ELSE 0 END), 0)::float8 AS draft_fees_inr
       FROM placement_fees
       GROUP BY client_id`
    );
    for (const row of res.rows as FeeAggRow[]) {
      map.set(Number(row.client_id), {
        paid: Number(row.paid_fees_inr || 0),
        pending: Number(row.pending_fees_inr || 0),
        draft: Number(row.draft_fees_inr || 0),
      });
    }
  } catch (err: any) {
    if (err?.code !== "42P01") throw err;
  }
  return map;
}

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("vendors.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const url = new URL(request.url);
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    const statusFilter = (url.searchParams.get("status") || "").trim().toLowerCase();
    const agreementFilter = (url.searchParams.get("agreement") || "").trim().toLowerCase();
    const sortParam = (url.searchParams.get("sort") || "newest").trim().toLowerCase();
    const pageRaw = url.searchParams.get("page");
    const limitRaw = url.searchParams.get("limit");

    const result = await query(
      `
      SELECT
        v.id,
        v.name,
        v.industry,
        v.service_type,
        COALESCE(v.website, v.website_url) AS website,
        v.address,
        v.commercials,
        v.invoice_days,
        v.invoice_agreement,
        v.agreement_enabled,
        v.status,
        v.remarks,
        v.created_by_user_id,
        COALESCE(NULLIF(TRIM(u.full_name), ''), u.email) AS owner_name,
        to_char(v.agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date,
        to_char(v.agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date,
        v.renewal_notice_days,
        v.created_at,
        COALESCE(jc.job_count, 0)::int AS job_count,
        COALESCE(jc.open_job_count, 0)::int AS open_job_count,
        COALESCE(ac.application_count, 0)::int AS application_count
      FROM vendors v
      LEFT JOIN users u ON u.id = v.created_by_user_id
      LEFT JOIN (
        SELECT
          vendor_id,
          COUNT(*)::int AS job_count,
          COUNT(*) FILTER (
            WHERE lower(COALESCE(status, 'open')) NOT IN ('closed', 'cancelled', 'canceled', 'filled', 'archived', 'rejected')
          )::int AS open_job_count
        FROM jobs
        WHERE vendor_id IS NOT NULL
        GROUP BY vendor_id
      ) jc ON jc.vendor_id = v.id
      LEFT JOIN (
        SELECT j.vendor_id, COUNT(a.id)::int AS application_count
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        WHERE j.vendor_id IS NOT NULL
        GROUP BY j.vendor_id
      ) ac ON ac.vendor_id = v.id
      ORDER BY v.created_at DESC NULLS LAST, v.id DESC
      `
    );

    const [contactsByClient, feesByClient] = await Promise.all([
      getContactsByClient(),
      getFeeTotalsByClient(),
    ]);

    const today = atsIsoDate();
    let rows = result.rows.map((r: any) => {
      const clientId = Number(r.id);
      const contacts = contactsByClient.get(clientId) || [];
      const fees = feesByClient.get(clientId) || { paid: 0, pending: 0, draft: 0 };
      const effectiveEnabled = Boolean(r.agreement_enabled ?? r.invoice_agreement);
      const { agreement_status, agreement_days_left } = computeAgreementStatus(
        effectiveEnabled,
        r.agreement_end_date,
        r.renewal_notice_days,
        today
      );
      return {
        ...r,
        contacts,
        owner_name: r.owner_name ?? null,
        job_count: Number(r.job_count || 0),
        open_job_count: Number(r.open_job_count || 0),
        application_count: Number(r.application_count || 0),
        paid_fees_inr: fees.paid,
        pending_fees_inr: fees.pending,
        draft_fees_inr: fees.draft,
        can_edit: canEditClient(r.created_by_user_id, user),
        agreement_status,
        agreement_days_left,
      };
    });

    if (q) {
      rows = rows.filter((r: any) => {
        const haystacks = [
          r.name,
          r.industry,
          r.service_type,
          r.website,
          r.owner_name,
          ...r.contacts.flatMap((c: ContactRow) => [c.name, c.email, c.phone, c.designation]),
        ];
        return haystacks.some((val) => val && String(val).toLowerCase().includes(q));
      });
    }

    if (statusFilter === "active" || statusFilter === "inactive") {
      rows = rows.filter((r: any) => String(r.status || "active").toLowerCase() === statusFilter);
    }

    if (agreementFilter && agreementFilter !== "all") {
      rows = rows.filter((r: any) => {
        if (agreementFilter === "due") return r.agreement_status === "warning" || r.agreement_status === "critical";
        if (agreementFilter === "none" || agreementFilter === "unknown") return r.agreement_status === "unknown";
        return r.agreement_status === agreementFilter;
      });
    }

    if (sortParam === "renewal") {
      rows.sort((a: any, b: any) => {
        const da = a.agreement_days_left === null ? 999999 : Number(a.agreement_days_left);
        const db = b.agreement_days_left === null ? 999999 : Number(b.agreement_days_left);
        return da - db || String(a.name || "").localeCompare(String(b.name || ""));
      });
    } else if (sortParam === "jobs") {
      rows.sort((a: any, b: any) => b.open_job_count - a.open_job_count || b.application_count - a.application_count);
    } else if (sortParam === "fees") {
      rows.sort(
        (a: any, b: any) =>
          b.paid_fees_inr + b.pending_fees_inr - (a.paid_fees_inr + a.pending_fees_inr)
      );
    } else if (sortParam === "name") {
      rows.sort((a: any, b: any) => String(a.name || "").localeCompare(String(b.name || "")));
    }

    const totalCount = rows.length;
    const headers: Record<string, string> = {
      "X-Total-Count": String(totalCount),
      "Cache-Control": "private, no-store",
    };

    if (pageRaw !== null || limitRaw !== null) {
      const limit = Math.min(200, Math.max(1, Number.parseInt(limitRaw || "25", 10) || 25));
      const page = Math.max(1, Number.parseInt(pageRaw || "1", 10) || 1);
      const start = (page - 1) * limit;
      rows = rows.slice(start, start + limit);
      headers["X-Page"] = String(page);
      headers["X-Limit"] = String(limit);
    }

    return NextResponse.json(rows, { headers });
  } catch (error) {
    console.error("Error fetching clients", error);
    return NextResponse.json({ error: "Failed to fetch clients" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("vendors.manage");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const access = auth.access;

    const body = await request.json().catch(() => null);
    if (body === null) {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const validated = validateClientPayload(body, "create");
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    const d = validated.data;

    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      const inserted = await connection.query(
        `
        INSERT INTO vendors (
          name, industry, service_type, website, address, commercials,
          invoice_days, invoice_agreement, agreement_enabled, status, remarks, website_url, created_by_user_id,
          agreement_start_date, agreement_end_date, renewal_notice_days
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::date,$15::date,$16)
        RETURNING
          id, name, industry, service_type, COALESCE(website, website_url) AS website,
          address, commercials, invoice_days, invoice_agreement, agreement_enabled, status, remarks,
          created_by_user_id,
          to_char(agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date,
          to_char(agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date,
          renewal_notice_days, created_at
        `,
        [
          d.name,
          d.industry ?? null,
          d.service_type ?? null,
          d.website ?? null,
          d.address ?? null,
          d.commercials ?? null,
          d.invoice_days ?? null,
          Boolean(d.invoice_agreement),
          Boolean(d.agreement_enabled),
          d.status ?? "Active",
          d.remarks ?? null,
          d.website ?? null,
          access.user_id,
          d.agreement_enabled ? d.agreement_start_date ?? null : null,
          d.agreement_enabled ? d.agreement_end_date ?? null : null,
          d.renewal_notice_days ?? 30,
        ]
      );
      const row = inserted.rows[0];
      const clientId = Number(row.id);

      if (Array.isArray(d.contacts)) {
        for (const c of d.contacts) {
          await connection.query(
            `
            INSERT INTO client_contacts (client_id, name, email, phone, designation)
            VALUES ($1, $2, $3, $4, $5)
            `,
            [clientId, c.name, c.email, c.phone, c.designation]
          );
        }
      }

      const contactsRes = await connection.query(
        `SELECT id, client_id, name, email, phone, designation, created_at
         FROM client_contacts
         WHERE client_id = $1
         ORDER BY created_at ASC, id ASC`,
        [clientId]
      );
      await connection.query("COMMIT");

      const { agreement_status, agreement_days_left } = computeAgreementStatus(
        Boolean(row.agreement_enabled),
        row.agreement_end_date,
        row.renewal_notice_days,
        atsIsoDate()
      );

      await writeAuditLog({
        actorUserId: access.user_id,
        action: "client.created",
        metadata: { client_id: clientId, name: row.name, status: row.status },
      });

      return NextResponse.json(
        {
          ...row,
          contacts: contactsRes.rows,
          can_edit: true,
          job_count: 0,
          open_job_count: 0,
          application_count: 0,
          paid_fees_inr: 0,
          pending_fees_inr: 0,
          draft_fees_inr: 0,
          agreement_status,
          agreement_days_left,
        },
        { status: 201 }
      );
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  } catch (err: any) {
    console.error("Error creating client", err);
    if (err?.code === "22007" || err?.code === "22P02") {
      return NextResponse.json({ error: "Invalid field value." }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to create client" }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";
import { atsIsoDate } from "@/lib/timezones";
import { canEditClient } from "@/lib/clients/access";
import { computeAgreementStatus, validateClientPayload } from "@/lib/clients/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getContacts(
  clientId: number,
  run: (sql: string, values: unknown[]) => Promise<{ rows: unknown[] }> = query
) {
  const res = await run(
    `
    SELECT id, client_id, name, email, phone, designation, created_at
    FROM client_contacts
    WHERE client_id = $1
    ORDER BY created_at ASC, id ASC
    `,
    [clientId]
  );
  return res.rows;
}

async function getLinkedCounts(clientId: number) {
  const jobRes = await query(
    `SELECT
       COUNT(*)::int AS total_jobs,
       COUNT(*) FILTER (
         WHERE lower(COALESCE(status, 'open')) NOT IN ('closed', 'cancelled', 'canceled', 'filled', 'archived', 'rejected')
       )::int AS open_jobs
     FROM jobs
     WHERE vendor_id = $1`,
    [clientId]
  );
  let unpaidFees = 0;
  let totalFees = 0;
  let paidFeesInr = 0;
  let pendingFeesInr = 0;
  try {
    const feeRes = await query(
      `SELECT
         COUNT(*)::int AS total_fees,
         COUNT(*) FILTER (WHERE status IN ('draft', 'invoiced'))::int AS unpaid_fees,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_inr ELSE 0 END), 0)::float8 AS paid_fees_inr,
         COALESCE(SUM(CASE WHEN status = 'invoiced' THEN amount_inr ELSE 0 END), 0)::float8 AS pending_fees_inr
       FROM placement_fees
       WHERE client_id = $1`,
      [clientId]
    );
    const fr = feeRes.rows[0] as any;
    totalFees = Number(fr?.total_fees || 0);
    unpaidFees = Number(fr?.unpaid_fees || 0);
    paidFeesInr = Number(fr?.paid_fees_inr || 0);
    pendingFeesInr = Number(fr?.pending_fees_inr || 0);
  } catch (err: any) {
    if (err?.code !== "42P01") throw err;
  }
  const jr = jobRes.rows[0] as any;
  return {
    jobs: Number(jr?.total_jobs || 0),
    open_jobs: Number(jr?.open_jobs || 0),
    unpaid_fees: unpaidFees,
    total_fees: totalFees,
    paid_fees_inr: paidFeesInr,
    pending_fees_inr: pendingFeesInr,
  };
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("vendors.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });

    const cRes = await query(
      `
      SELECT
        v.id, v.name, v.industry, v.service_type, COALESCE(v.website, v.website_url) AS website,
        v.address, v.commercials, v.invoice_days, v.invoice_agreement, v.agreement_enabled, v.status, v.remarks,
        v.created_by_user_id,
        COALESCE(NULLIF(TRIM(u.full_name), ''), u.email) AS owner_name,
        to_char(v.agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date,
        to_char(v.agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date,
        v.renewal_notice_days, v.created_at
      FROM vendors v
      LEFT JOIN users u ON u.id = v.created_by_user_id
      WHERE v.id = $1
      `,
      [clientId]
    );
    const client = cRes.rows[0] as any;
    if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const [contacts, linkedCounts, hasTeam] = await Promise.all([
      getContacts(clientId),
      getLinkedCounts(clientId),
      hasJobTeamTable(),
    ]);

    const jobsRes = auth.access.permissions["jobs.view"]
      ? await query(
          `SELECT id, title, company, location, status, description, created_at
           FROM jobs j
           WHERE j.vendor_id = $2 AND ${jobAccessPredicate("j", "$1")}
           ORDER BY j.created_at DESC NULLS LAST, j.id DESC`,
          [user.user_id, clientId]
        )
      : { rows: [] };

    const candidatesRes = await query(
      `
      SELECT
        a.id AS application_id,
        a.stage,
        a.updated_at,
        c.id AS candidate_id,
        c.full_name AS candidate_full_name,
        c.email AS candidate_email,
        j.id AS job_id,
        j.title AS job_title
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN candidates c ON c.id = a.candidate_id
      WHERE j.vendor_id = $2 AND ${applicationAccessPredicate("a", "$1", hasTeam)}
      ORDER BY a.updated_at DESC NULLS LAST, a.id DESC
      `,
      [user.user_id, clientId]
    );

    const { agreement_status, agreement_days_left } = computeAgreementStatus(
      Boolean(client.agreement_enabled ?? client.invoice_agreement),
      client.agreement_end_date,
      client.renewal_notice_days,
      atsIsoDate()
    );

    const candidatesApplied = (candidatesRes.rows as any[]).map((row) => ({
      ...row,
      full_name: row.candidate_full_name,
      candidate_name: row.candidate_full_name,
    }));

    return NextResponse.json(
      {
        client: {
          ...client,
          contacts,
          can_edit: canEditClient(client.created_by_user_id, user),
          agreement_status,
          agreement_days_left,
          open_job_count: linkedCounts.open_jobs,
          job_count: linkedCounts.jobs,
          paid_fees_inr: linkedCounts.paid_fees_inr,
          pending_fees_inr: linkedCounts.pending_fees_inr,
        },
        linked_counts: linkedCounts,
        jobs: jobsRes.rows,
        candidates_applied: candidatesApplied,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Error fetching client detail", error);
    return NextResponse.json({ error: "Failed to fetch client detail" }, { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("vendors.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });

    const body = await request.json().catch(() => null);
    if (body === null) {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const existingRes = await query(
      `SELECT
         id,
         created_by_user_id,
         COALESCE(agreement_enabled, invoice_agreement, FALSE) AS agreement_enabled,
         to_char(agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date,
         to_char(agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date
       FROM vendors
       WHERE id = $1
       LIMIT 1`,
      [clientId]
    );
    const existing = existingRes.rows[0] as any;
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!canEditClient(existing.created_by_user_id, user)) {
      return NextResponse.json({ error: "Forbidden: you can only edit clients you own." }, { status: 403 });
    }

    const validated = validateClientPayload(body, "update", {
      agreement_enabled: Boolean(existing.agreement_enabled),
      agreement_start_date: existing.agreement_start_date ?? null,
      agreement_end_date: existing.agreement_end_date ?? null,
    });
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    const d = validated.data;

    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      const setClauses: string[] = [`updated_at = NOW()`];
      const values: unknown[] = [];
      const addVal = (v: unknown) => {
        values.push(v);
        return `$${values.length}`;
      };

      if ("name" in d) setClauses.push(`name = ${addVal(d.name)}`);
      if ("industry" in d) setClauses.push(`industry = ${addVal(d.industry)}`);
      if ("service_type" in d) setClauses.push(`service_type = ${addVal(d.service_type)}`);
      if ("website" in d) {
        const p = addVal(d.website);
        setClauses.push(`website = ${p}`, `website_url = ${p}`);
      }
      if ("address" in d) setClauses.push(`address = ${addVal(d.address)}`);
      if ("commercials" in d) setClauses.push(`commercials = ${addVal(d.commercials)}`);
      if ("invoice_days" in d) setClauses.push(`invoice_days = ${addVal(d.invoice_days)}`);
      if ("invoice_agreement" in d) setClauses.push(`invoice_agreement = ${addVal(Boolean(d.invoice_agreement))}`);
      if ("agreement_enabled" in d) setClauses.push(`agreement_enabled = ${addVal(Boolean(d.agreement_enabled))}`);
      if ("status" in d) setClauses.push(`status = ${addVal(d.status)}`);
      if ("remarks" in d) setClauses.push(`remarks = ${addVal(d.remarks)}`);
      if ("agreement_start_date" in d) {
        setClauses.push(`agreement_start_date = ${addVal(d.agreement_start_date)}::date`);
      }
      if ("agreement_end_date" in d) {
        setClauses.push(`agreement_end_date = ${addVal(d.agreement_end_date)}::date`);
      }
      if ("renewal_notice_days" in d) {
        setClauses.push(`renewal_notice_days = ${addVal(d.renewal_notice_days)}::int`);
      }

      const idPh = addVal(clientId);
      const updated = await connection.query(
        `
        UPDATE vendors
        SET ${setClauses.join(", ")}
        WHERE id = ${idPh}
        RETURNING
          id, name, industry, service_type, COALESCE(website, website_url) AS website,
          address, commercials, invoice_days, invoice_agreement, agreement_enabled, status, remarks,
          created_by_user_id,
          to_char(agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date,
          to_char(agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date,
          renewal_notice_days, created_at
        `,
        values
      );
      if (updated.rowCount === 0) {
        await connection.query("ROLLBACK");
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      // Preserve existing contact IDs by diffing/upserting against current rows.
      if (Array.isArray(d.contacts)) {
        const existingContactsRes = await connection.query(
          `SELECT id FROM client_contacts WHERE client_id = $1`,
          [clientId]
        );
        const existingIds = new Set<number>(
          (existingContactsRes.rows as Array<{ id: number | string }>).map((r) => Number(r.id))
        );
        const keptIds: number[] = [];

        for (const c of d.contacts) {
          if (c.id && existingIds.has(c.id)) {
            await connection.query(
              `UPDATE client_contacts
               SET name = $1, email = $2, phone = $3, designation = $4, updated_at = NOW()
               WHERE id = $5 AND client_id = $6`,
              [c.name, c.email, c.phone, c.designation, c.id, clientId]
            );
            keptIds.push(c.id);
          } else {
            const ins = await connection.query(
              `INSERT INTO client_contacts (client_id, name, email, phone, designation)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING id`,
              [clientId, c.name, c.email, c.phone, c.designation]
            );
            keptIds.push(Number(ins.rows[0].id));
          }
        }

        const toDelete = [...existingIds].filter((id) => !keptIds.includes(id));
        if (toDelete.length > 0) {
          await connection.query(
            `DELETE FROM client_contacts WHERE client_id = $1 AND id = ANY($2::bigint[])`,
            [clientId, toDelete]
          );
        }
      }

      const contactRows = await getContacts(clientId, connection.query.bind(connection));
      await connection.query("COMMIT");

      const row = updated.rows[0] as any;
      const { agreement_status, agreement_days_left } = computeAgreementStatus(
        Boolean(row.agreement_enabled ?? row.invoice_agreement),
        row.agreement_end_date,
        row.renewal_notice_days,
        atsIsoDate()
      );

      await writeAuditLog({
        actorUserId: user.user_id,
        action: "client.updated",
        metadata: { client_id: clientId, name: row.name, status: row.status },
      });

      return NextResponse.json({
        ...row,
        contacts: contactRows,
        can_edit: canEditClient(row.created_by_user_id, user),
        agreement_status,
        agreement_days_left,
      });
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  } catch (error: any) {
    console.error("Error updating client", error);
    if (error?.code === "22007" || error?.code === "22P02") {
      return NextResponse.json({ error: "Invalid field value." }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to update client" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("vendors.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });

    const existingRes = await query(
      `SELECT id, name, created_by_user_id FROM vendors WHERE id = $1 LIMIT 1`,
      [clientId]
    );
    const existing = existingRes.rows[0] as any;
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!canEditClient(existing.created_by_user_id, user)) {
      return NextResponse.json({ error: "Forbidden: you can only delete clients you own." }, { status: 403 });
    }

    const counts = await getLinkedCounts(clientId);
    if (counts.open_jobs > 0 || counts.unpaid_fees > 0) {
      return NextResponse.json(
        {
          error: "Cannot delete client with open jobs or unpaid placement fees. Set status to Inactive instead.",
          linked_jobs: counts.jobs,
          linked_open_jobs: counts.open_jobs,
          unpaid_fees: counts.unpaid_fees,
        },
        { status: 409 }
      );
    }

    const result = await query(`DELETE FROM vendors WHERE id = $1`, [clientId]);
    if (result.rowCount === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "client.deleted",
      metadata: { client_id: clientId, name: existing.name, linked_jobs: counts.jobs },
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Error deleting client", error);
    return NextResponse.json({ error: "Failed to delete client" }, { status: 500 });
  }
}

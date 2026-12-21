import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";

function canSeeAllClients(access: { role: string; access_scope: string }) {
  const role = String(access.role || "").toLowerCase();
  return role === "workspace_owner" || role === "admin" || access.access_scope === "all";
}

async function getContacts(clientId: number, run: (sql: string, values: [number]) => Promise<{ rows: unknown[] }> = query) {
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

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("vendors.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const seeAll = canSeeAllClients(user);
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });

    const cRes = await query(
      `
      SELECT
        id, name, industry, service_type, COALESCE(website, website_url) AS website,
        address, commercials, invoice_days, invoice_agreement, agreement_enabled, status, remarks,
        to_char(agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date, to_char(agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date, renewal_notice_days, created_at
      FROM vendors
      WHERE id = $1 ${seeAll ? "" : "AND created_by_user_id = $2"}
      `,
      seeAll ? [clientId] : [clientId, user.user_id]
    );
    const client = cRes.rows[0];
    if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const contacts = await getContacts(clientId);

    const hasTeam = await hasJobTeamTable();
    const jobsRes = auth.access.permissions["jobs.view"] ? await query(
      `SELECT id, title, company, location, status, description, created_at
       FROM jobs j
       WHERE j.vendor_id = $2 AND ${jobAccessPredicate("j", "$1")}
       ORDER BY j.created_at DESC NULLS LAST, j.id DESC`,
      [user.user_id, clientId]
    ) : { rows: [] };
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
    return NextResponse.json({ client: { ...client, contacts }, jobs: jobsRes.rows, candidates_applied: candidatesRes.rows });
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
    const seeAll = canSeeAllClients(user);
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });

    const body = await request.json();
    const {
      name,
      industry,
      service_type,
      website,
      address,
      commercials,
      invoice_days,
      invoice_agreement,
      agreement_enabled,
      status,
      remarks,
      agreement_start_date,
      agreement_end_date,
      renewal_notice_days,
      contacts,
    } = body ?? {};
    const invoiceDaysNum =
      invoice_days === null || invoice_days === undefined || String(invoice_days).trim() === ""
        ? null
        : Number(invoice_days);
    if (invoiceDaysNum !== null && (!Number.isFinite(invoiceDaysNum) || invoiceDaysNum < 0)) {
      return NextResponse.json({ error: "invoice_days must be a valid number" }, { status: 400 });
    }
    const isAgreementEnabled =
      typeof agreement_enabled === "boolean"
        ? agreement_enabled
        : typeof invoice_agreement === "boolean"
          ? invoice_agreement
          : null;
    if (isAgreementEnabled === true && (!agreement_start_date || !agreement_end_date)) {
      return NextResponse.json(
        { error: "agreement_start_date and agreement_end_date are required when agreement is enabled" },
        { status: 400 }
      );
    }

    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      const setClauses: string[] = [
        `updated_at = NOW()`,
      ];
      const values: unknown[] = [];
      const addVal = (v: unknown) => {
        values.push(v);
        return `$${values.length}`;
      };
      if (typeof name === "string" && name.trim()) setClauses.push(`name = ${addVal(name.trim())}`);
      if ("industry" in (body ?? {})) setClauses.push(`industry = ${addVal(typeof industry === "string" ? (industry.trim() || null) : null)}`);
      if ("service_type" in (body ?? {})) setClauses.push(`service_type = ${addVal(typeof service_type === "string" ? (service_type.trim() || null) : null)}`);
      if ("website" in (body ?? {})) {
        const cleanWeb = typeof website === "string" ? (website.trim() || null) : null;
        const p = addVal(cleanWeb);
        setClauses.push(`website = ${p}`, `website_url = ${p}`);
      }
      if ("address" in (body ?? {})) setClauses.push(`address = ${addVal(typeof address === "string" ? (address.trim() || null) : null)}`);
      if ("commercials" in (body ?? {})) setClauses.push(`commercials = ${addVal(typeof commercials === "string" ? (commercials.trim() || null) : null)}`);
      if ("invoice_days" in (body ?? {})) setClauses.push(`invoice_days = ${addVal(invoiceDaysNum === null ? null : String(Math.trunc(invoiceDaysNum)))}`);
      if (typeof invoice_agreement === "boolean") setClauses.push(`invoice_agreement = ${addVal(invoice_agreement)}`);
      if (typeof isAgreementEnabled === "boolean") {
        const enPh = addVal(isAgreementEnabled);
        setClauses.push(`agreement_enabled = ${enPh}`);
        if (!isAgreementEnabled) {
          setClauses.push(`agreement_start_date = NULL`, `agreement_end_date = NULL`);
        }
      }
      if (typeof status === "string" && status.trim()) setClauses.push(`status = ${addVal(status.trim())}`);
      if ("remarks" in (body ?? {})) setClauses.push(`remarks = ${addVal(typeof remarks === "string" ? (remarks.trim() || null) : null)}`);
      if (isAgreementEnabled !== false && "agreement_start_date" in (body ?? {})) {
        setClauses.push(`agreement_start_date = ${addVal(agreement_start_date || null)}::date`);
      }
      if (isAgreementEnabled !== false && "agreement_end_date" in (body ?? {})) {
        setClauses.push(`agreement_end_date = ${addVal(agreement_end_date || null)}::date`);
      }
      if (renewal_notice_days !== undefined && renewal_notice_days !== "" && renewal_notice_days !== null && Number.isFinite(Number(renewal_notice_days))) {
        setClauses.push(`renewal_notice_days = ${addVal(Number(renewal_notice_days))}::int`);
      }
      const idPh = addVal(clientId);
      const ownerWhere = seeAll ? "" : `AND created_by_user_id = ${addVal(user.user_id)}`;

      const updated = await connection.query(
        `
        UPDATE vendors
        SET ${setClauses.join(", ")}
        WHERE id = ${idPh} ${ownerWhere}
        RETURNING
          id, name, industry, service_type, COALESCE(website, website_url) AS website,
          address, commercials, invoice_days, invoice_agreement, agreement_enabled, status, remarks,
          to_char(agreement_start_date, 'YYYY-MM-DD') AS agreement_start_date, to_char(agreement_end_date, 'YYYY-MM-DD') AS agreement_end_date, renewal_notice_days, created_at
        `,
        values
      );
      if (updated.rowCount === 0) {
        await connection.query("ROLLBACK");
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      if (Array.isArray(contacts)) {
        await connection.query(`DELETE FROM client_contacts WHERE client_id = $1`, [clientId]);
        for (const c of contacts) {
          const nm = String(c?.name || "").trim();
          if (!nm) continue;
          await connection.query(
            `INSERT INTO client_contacts (client_id, name, email, phone, designation) VALUES ($1, $2, $3, $4, $5)`,
            [clientId, nm, c?.email || null, c?.phone || null, c?.designation || null]
          );
        }
      }

      const contactRows = await getContacts(clientId, connection.query.bind(connection));
      await connection.query("COMMIT");
      return NextResponse.json({ ...updated.rows[0], contacts: contactRows });
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Error updating client", error);
    return NextResponse.json({ error: "Failed to update client" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("vendors.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const seeAll = canSeeAllClients(user);
    const clientId = parsePositiveInt(params.id);
    if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
    const result = await query(
      `DELETE FROM vendors WHERE id = $1 ${seeAll ? "" : "AND created_by_user_id = $2"}`,
      seeAll ? [clientId] : [clientId, user.user_id]
    );
    if (result.rowCount === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Error deleting client", error);
    return NextResponse.json({ error: "Failed to delete client" }, { status: 500 });
  }
}

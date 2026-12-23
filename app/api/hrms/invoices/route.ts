import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/rbac";
import {
  calculateClientInvoice,
  defaultInvoiceDateForPeriod,
  generateClientInvoiceRecord,
  listClientInvoices,
  listInvoiceProfiles,
  suggestedPreDojAbsentDays,
  suggestNextInvoiceNumber,
} from "@/lib/hrms/clientInvoices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

const postSchema = z.object({
  profileId: z.coerce.number().int().positive(),
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(2000).max(2100),
  absentDays: z.coerce.number().min(0).max(31),
  invoiceNumber: z.string().trim().max(40).optional(),
  invoiceDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  descriptionOverride: z.string().trim().max(260).optional(),
  preview: z.boolean().optional(),
});

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const reveal = new URL(request.url).searchParams.get("reveal") === "1";
  try {
    const [profiles, invoices, nextInvoiceNumber] = await Promise.all([
      listInvoiceProfiles(reveal),
      listClientInvoices(),
      suggestNextInvoiceNumber(),
    ]);
    return NextResponse.json({ profiles, invoices, nextInvoiceNumber }, { headers: NO_STORE_HEADERS });
  } catch (err: any) {
    if (err?.code === "42P01") {
      return NextResponse.json(
        { profiles: [], invoices: [], nextInvoiceNumber: "B2B/04", migration_required: true },
        { headers: NO_STORE_HEADERS },
      );
    }
    console.error("GET /api/hrms/invoices", err);
    return NextResponse.json({ error: "Failed to load client invoices." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const raw = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter valid employee, month, year, and absent days." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const input = parsed.data;

  try {
    if (input.preview) {
      const profiles = await listInvoiceProfiles(false);
      const profile = profiles.find((p) => p.id === input.profileId);
      if (!profile) {
        return NextResponse.json({ error: "Invoice profile not found." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const calculation = calculateClientInvoice({
        monthlyBillingInr: profile.monthly_billing_inr,
        year: input.year,
        month: input.month,
        absentDays: input.absentDays,
        gstRatePercent: profile.gst_rate_percent,
      });
      return NextResponse.json(
        {
          preview: true,
          calculation,
          suggestedPreDojAbsentDays: suggestedPreDojAbsentDays(profile.date_of_joining, input.year, input.month),
          suggestedInvoiceDate: defaultInvoiceDateForPeriod(input.year, input.month),
          description:
            input.descriptionOverride || `Recruitment Services fee of ${profile.full_name} for ${profile.role_label}`,
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    const invoice = await generateClientInvoiceRecord({
      profileId: input.profileId,
      year: input.year,
      month: input.month,
      absentDays: input.absentDays,
      invoiceNumber: input.invoiceNumber || null,
      invoiceDate: input.invoiceDate || null,
      descriptionOverride: input.descriptionOverride || null,
      actorUserId: auth.access.user_id,
    });
    const nextInvoiceNumber = await suggestNextInvoiceNumber();
    return NextResponse.json({ invoice, nextInvoiceNumber }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err: any) {
    const code = err?.code;
    if (code === "NOT_FOUND") {
      return NextResponse.json({ error: err.message }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (code === "DUPLICATE_INVOICE") {
      return NextResponse.json({ error: err.message }, { status: 409, headers: NO_STORE_HEADERS });
    }
    if (err instanceof Error && /must be|valid/i.test(err.message)) {
      return NextResponse.json({ error: err.message }, { status: 400, headers: NO_STORE_HEADERS });
    }
    console.error("POST /api/hrms/invoices", err);
    return NextResponse.json({ error: "Failed to generate invoice." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

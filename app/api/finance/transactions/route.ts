import { NextResponse } from "next/server";
import {
  deleteTransaction,
  getWorkspace,
  listGroupedTransactions,
  listTransactions,
  toMinor,
  updateTransactionGroup,
  upsertTransaction,
} from "@/lib/finance/service";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const access = await requirePermission("finance.view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const url = new URL(request.url);
    const workspace = await getWorkspace();
    const transactions = await listTransactions({
      workspaceId: workspace.id,
      kind: url.searchParams.get("kind") ?? "all",
      queryText: url.searchParams.get("q") ?? "",
      fromDate: url.searchParams.get("from") ?? "",
      toDate: url.searchParams.get("to") ?? "",
      sort: (url.searchParams.get("sort") as "asc" | "desc" | null) ?? "desc",
    });
    const groupedTransactions = await listGroupedTransactions({
      workspaceId: workspace.id,
      kind: url.searchParams.get("kind") ?? "all",
      queryText: url.searchParams.get("q") ?? "",
      fromDate: url.searchParams.get("from") ?? "",
      toDate: url.searchParams.get("to") ?? "",
      sort: (url.searchParams.get("sort") as "asc" | "desc" | null) ?? "desc",
    });
    return NextResponse.json({ transactions, groupedTransactions }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/transactions", error);
    return NextResponse.json({ error: "Failed to load transactions." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const body = (await request.json()) as {
      kind: string;
      date: string;
      description: string;
      category?: string;
      amount: string | number;
      partnerId?: number | null;
      accountEntryType?: "debit" | "credit" | null;
      payments?: Array<{ partnerId: number; amountMinor: number }>;
      shares?: Array<{ partnerId: number; amountMinor: number }>;
      metadata?: Record<string, unknown>;
    };
    const workspace = await getWorkspace();
    const totalMinor = typeof body.amount === "number" ? body.amount : toMinor(body.amount);
    const transaction = await upsertTransaction({
      workspaceId: workspace.id,
      kind: body.kind as never,
      date: body.date,
      description: body.description,
      category: body.category ?? "General",
      totalMinor,
      partnerId: body.partnerId ?? null,
      accountEntryType: body.accountEntryType ?? null,
      payments: body.payments ?? [],
      shares: body.shares ?? [],
      metadata: body.metadata ?? {},
      createdByUserId: access.access.user_id,
    });
    return NextResponse.json({ transaction }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/finance/transactions", error);
    return NextResponse.json({ error: "Unable to save transaction." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const body = (await request.json()) as {
      id: number;
      kind: string;
      date: string;
      description: string;
      category?: string;
      amount: string | number;
      partnerId?: number | null;
      accountEntryType?: "debit" | "credit" | null;
      payments?: Array<{ partnerId: number; amountMinor: number }>;
      shares?: Array<{ partnerId: number; amountMinor: number }>;
      metadata?: Record<string, unknown>;
    };
    const workspace = await getWorkspace();
    const totalMinor = typeof body.amount === "number" ? body.amount : toMinor(body.amount);
    const transaction = await updateTransactionGroup({
      id: body.id,
      workspaceId: workspace.id,
      kind: body.kind as never,
      date: body.date,
      description: body.description,
      category: body.category ?? "General",
      totalMinor,
      partnerId: body.partnerId ?? null,
      accountEntryType: body.accountEntryType ?? null,
      payments: body.payments ?? [],
      shares: body.shares ?? [],
      metadata: body.metadata ?? {},
      createdByUserId: access.access.user_id,
    });
    return NextResponse.json({ transaction }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("PUT /api/finance/transactions", error);
    return NextResponse.json({ error: "Unable to update transaction." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const url = new URL(request.url);
    const id = parsePositiveInt(url.searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "Valid id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    const workspace = await getWorkspace();
    await deleteTransaction(workspace.id, id);
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("DELETE /api/finance/transactions", error);
    return NextResponse.json({ error: "Failed to delete transaction." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

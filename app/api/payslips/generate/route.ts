import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { generatePayslipForAccess } from "@/lib/salary/generatePayslip";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  return generatePayslipForAccess(request, auth.access);
}

"use client";
import FinanceBooks from "@/components/finance/FinanceBooks";
import AccessGate from "@/components/AccessGate";
export default function FinancePage() {
  return <AccessGate permissionKey="finance.view"><FinanceBooks /></AccessGate>;
}

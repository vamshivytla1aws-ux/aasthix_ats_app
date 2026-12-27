"use client";

import React, { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import useSWR from "swr";
import { ChevronDown, ChevronRight, Network, Search } from "lucide-react";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { ATS_EASE, SkeletonShimmer } from "@/components/ui/MotionPrimitives";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type OrgNode = {
  id: number;
  full_name: string;
  email?: string;
  role?: string;
  department: string | null;
  designation: string | null;
  employment_status: string;
  reporting_manager_user_id: number | null;
};

type TreeNode = OrgNode & { children: TreeNode[] };

function buildTree(nodes: OrgNode[]): TreeNode[] {
  const map = new Map<number, TreeNode>();
  for (const n of nodes) map.set(Number(n.id), { ...n, id: Number(n.id), children: [] });
  const roots: TreeNode[] = [];
  const hasParent = new Set<number>();
  for (const node of map.values()) {
    const managerId = node.reporting_manager_user_id ? Number(node.reporting_manager_user_id) : null;
    if (managerId && managerId !== node.id && map.has(managerId)) {
      map.get(managerId)!.children.push(node);
      hasParent.add(node.id);
    } else {
      roots.push(node);
    }
  }
  // Ensure cyclic manager pairs are still rendered as roots instead of vanishing.
  const visited = new Set<number>();
  const walk = (n: TreeNode) => {
    if (visited.has(n.id)) return;
    visited.add(n.id);
    for (const c of n.children) walk(c);
  };
  for (const r of roots) walk(r);
  for (const node of map.values()) {
    if (!visited.has(node.id) && hasParent.has(node.id)) {
      roots.push(node);
      walk(node);
    }
  }
  return roots;
}

function OrgBranch({
  node,
  canOpenProfile,
  collapsed,
  toggle,
  depth = 0,
}: {
  node: TreeNode;
  canOpenProfile: boolean;
  collapsed: Set<number>;
  toggle: (id: number) => void;
  depth?: number;
}) {
  const isCollapsed = collapsed.has(node.id);
  const hasChildren = node.children.length > 0;
  return (
    <div className={depth > 0 ? "ml-6 border-l border-slate-200 pl-4 dark:border-slate-700" : ""}>
      <div className="mb-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-2xs dark:border-slate-700 dark:bg-slate-900">
        {hasChildren ? (
          <button
            type="button"
            onClick={() => toggle(node.id)}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label={isCollapsed ? `Expand ${node.full_name}` : `Collapse ${node.full_name}`}
          >
            {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        ) : (
          <span className="inline-block h-4 w-4" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {canOpenProfile ? (
              <Link
                href={`/hrms/employees/${node.id}`}
                className="text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-400"
              >
                {node.full_name}
              </Link>
            ) : (
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {node.full_name}
              </span>
            )}
            {node.designation ? (
              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {node.designation}
              </span>
            ) : null}
            {node.department ? (
              <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                {node.department}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {node.email ? node.email : "Direct team structure"}
            {hasChildren ? ` · ${node.children.length} direct report${node.children.length === 1 ? "" : "s"}` : ""}
          </div>
        </div>
      </div>
      <AnimatePresence initial={false}>
      {hasChildren && !isCollapsed ? (
        <motion.div
          key="children"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.18, ease: ATS_EASE }}
        >
          {node.children.map((child) => (
            <OrgBranch
              key={child.id}
              node={child}
              canOpenProfile={canOpenProfile}
              collapsed={collapsed}
              toggle={toggle}
              depth={depth + 1}
            />
          ))}
        </motion.div>
      ) : null}
      </AnimatePresence>
    </div>
  );
}

export default function OrgChartPage() {
  const { data, error, isLoading } = useSWR<{ nodes: OrgNode[]; can_open_profile: boolean }>(
    "/api/hrms/org-chart",
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("all");
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());

  const nodes = useMemo(() => data?.nodes || [], [data?.nodes]);
  const departments = useMemo(
    () =>
      Array.from(new Set(nodes.map((n) => (n.department || "").trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [nodes],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return nodes.filter((n) => {
      if (department !== "all" && (n.department || "") !== department) return false;
      if (!q) return true;
      return (
        n.full_name.toLowerCase().includes(q) ||
        (n.email || "").toLowerCase().includes(q) ||
        (n.designation || "").toLowerCase().includes(q) ||
        (n.department || "").toLowerCase().includes(q)
      );
    });
  }, [department, nodes, search]);

  const roots = useMemo(() => buildTree(filtered), [filtered]);

  function toggle(id: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <AccessGate permissionKey="employee_directory.view_self">
      <ModulePageFrame
        title="Organization Chart"
        subtitle="Reporting hierarchy across active employees and departments."
        metrics={
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <Network className="h-3.5 w-3.5 text-indigo-600" />
            {nodes.length} active people · {departments.length} departments
          </span>
        }
        actions={
          <Link href="/hrms" className={UI.secondaryButton + " py-1.5 text-xs"}>
            ← HRMS Home
          </Link>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-3 dark:border-slate-700 dark:bg-slate-900">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, title, email, or department…"
                className={UI.input + " pl-9"}
              />
            </div>
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className={UI.select}
            >
              <option value="all">All departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          {error ? (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
              Failed to load organization chart.
            </div>
          ) : isLoading ? (
            <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
              {[0, 1, 2, 3].map((i) => (
                <SkeletonShimmer key={i} className={`h-14 rounded-xl ${i > 0 ? "ml-6 w-[calc(100%-1.5rem)]" : "w-full"}`} />
              ))}
            </div>
          ) : roots.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              No active employees match your filters.
            </div>
          ) : (
            <div>
              {roots.map((root) => (
                <OrgBranch
                  key={root.id}
                  node={root}
                  canOpenProfile={Boolean(data?.can_open_profile)}
                  collapsed={collapsed}
                  toggle={toggle}
                />
              ))}
            </div>
          )}
        </div>
      </ModulePageFrame>
    </AccessGate>
  );
}

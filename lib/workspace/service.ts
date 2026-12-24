import { query } from "@/lib/db";
import { normalizeRole } from "@/lib/rbac";
import type { WorkspaceDefaults, WorkspaceLayout, WorkspacePreference } from "@/lib/workspace/types";

const DEFAULT_DENSITY = "compact";
const MAX_JSON_BYTES = 4096;
const MAX_LIST_ITEMS = 50;
const MAX_ITEM_LENGTH = 80;

type PrefRow = {
  user_id: number;
  default_landing: string | null;
  density: string | null;
  scope: Record<string, unknown> | null;
  filters: Record<string, unknown> | null;
  widget_pins: unknown[] | null;
  layout: Record<string, unknown> | null;
  updated_at: string | null;
};

function isMissingTableError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "42P01";
}

function normalizeDensity(value: string | null | undefined) {
  if (value === "comfortable" || value === "compact" || value === "ultra") return value;
  return DEFAULT_DENSITY;
}

function sanitizeLandingPath(value: unknown): string {
  if (typeof value !== "string") return "/dashboard";
  const trimmed = value.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/dashboard";
  }
  if (Array.from(trimmed).some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127)) {
    return "/dashboard";
  }
  return trimmed.slice(0, 200);
}

function asStringList(value: unknown[] | null | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, MAX_ITEM_LENGTH))
    .slice(0, MAX_LIST_ITEMS);
}

function normalizeObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const obj = value as Record<string, unknown>;
  try {
    return JSON.stringify(obj).length <= MAX_JSON_BYTES ? obj : {};
  } catch {
    return {};
  }
}

function rowToPreference(row: PrefRow | null): WorkspacePreference {
  return {
    default_landing: row?.default_landing ? sanitizeLandingPath(row.default_landing) : null,
    density: normalizeDensity(row?.density),
    scope: normalizeObject(row?.scope),
    filters: normalizeObject(row?.filters),
    widget_pins: asStringList(row?.widget_pins),
    updated_at: row?.updated_at ?? null,
  };
}

function rowToLayout(row: PrefRow | null): WorkspaceLayout {
  const rawLayout = normalizeObject(row?.layout);
  const dashboardLayout = normalizeObject(rawLayout.dashboard);
  return {
    modules: normalizeObject(rawLayout.modules),
    dashboard: {
      widgets: asStringList((dashboardLayout.widgets as unknown[]) ?? []),
      hidden_widgets: asStringList((dashboardLayout.hidden_widgets as unknown[]) ?? []),
    },
    updated_at: row?.updated_at ?? null,
  };
}

export async function getWorkspacePreferences(userId: number): Promise<WorkspacePreference> {
  try {
    const res = await query(
      `SELECT user_id, default_landing, density, scope, filters, widget_pins, layout, updated_at
       FROM workspace_user_preferences
       WHERE user_id = $1
       LIMIT 1`,
      [userId]
    );
    const row = (res.rows[0] as PrefRow | undefined) ?? null;
    return rowToPreference(row);
  } catch (error) {
    if (isMissingTableError(error)) return rowToPreference(null);
    throw error;
  }
}

export async function updateWorkspacePreferences(userId: number, patch: Partial<WorkspacePreference>) {
  const hasLanding = patch.default_landing !== undefined;
  const hasDensity = patch.density !== undefined;
  const hasScope = patch.scope !== undefined;
  const hasFilters = patch.filters !== undefined;
  const hasPins = patch.widget_pins !== undefined;

  const defaultLanding = hasLanding ? sanitizeLandingPath(patch.default_landing) : null;
  const density = hasDensity ? normalizeDensity(patch.density) : null;
  const scope = hasScope ? JSON.stringify(normalizeObject(patch.scope)) : null;
  const filters = hasFilters ? JSON.stringify(normalizeObject(patch.filters)) : null;
  const widgetPins = hasPins ? JSON.stringify(asStringList(Array.isArray(patch.widget_pins) ? patch.widget_pins : [])) : null;

  try {
    const res = await query(
      `INSERT INTO workspace_user_preferences (user_id, default_landing, density, scope, filters, widget_pins, updated_at)
       VALUES (
         $1,
         COALESCE($2, '/dashboard'),
         COALESCE($3, $7),
         COALESCE($4::jsonb, '{}'::jsonb),
         COALESCE($5::jsonb, '{}'::jsonb),
         COALESCE($6::jsonb, '[]'::jsonb),
         NOW()
       )
       ON CONFLICT (user_id) DO UPDATE SET
        default_landing = COALESCE($2, workspace_user_preferences.default_landing),
        density = COALESCE($3, workspace_user_preferences.density),
        scope = COALESCE($4::jsonb, workspace_user_preferences.scope),
        filters = COALESCE($5::jsonb, workspace_user_preferences.filters),
        widget_pins = COALESCE($6::jsonb, workspace_user_preferences.widget_pins),
        updated_at = NOW()
       RETURNING user_id, default_landing, density, scope, filters, widget_pins, layout, updated_at`,
      [userId, defaultLanding, density, scope, filters, widgetPins, DEFAULT_DENSITY]
    );
    return rowToPreference(res.rows[0] as PrefRow);
  } catch (error) {
    if (isMissingTableError(error)) return rowToPreference(null);
    throw error;
  }
}

export async function getWorkspaceLayout(userId: number): Promise<WorkspaceLayout> {
  try {
    const res = await query(
      `SELECT user_id, default_landing, density, scope, filters, widget_pins, layout, updated_at
       FROM workspace_user_preferences
       WHERE user_id = $1
       LIMIT 1`,
      [userId]
    );
    const row = (res.rows[0] as PrefRow | undefined) ?? null;
    return rowToLayout(row);
  } catch (error) {
    if (isMissingTableError(error)) return rowToLayout(null);
    throw error;
  }
}

export async function updateWorkspaceLayout(
  userId: number,
  layout: WorkspaceLayout["modules"],
  dashboard: Partial<WorkspaceLayout["dashboard"]> | null | undefined,
) {
  const safeDashboard = dashboard && typeof dashboard === "object" && !Array.isArray(dashboard) ? dashboard : {};
  const mergedLayout = {
    modules: normalizeObject(layout),
    dashboard: {
      widgets: asStringList(safeDashboard.widgets),
      hidden_widgets: asStringList(safeDashboard.hidden_widgets),
    },
  };
  try {
    const res = await query(
      `INSERT INTO workspace_user_preferences (user_id, layout, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
        layout = EXCLUDED.layout,
        updated_at = NOW()
       RETURNING user_id, default_landing, density, scope, filters, widget_pins, layout, updated_at`,
      [userId, JSON.stringify(mergedLayout)]
    );
    return rowToLayout(res.rows[0] as PrefRow);
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        modules: mergedLayout.modules,
        dashboard: mergedLayout.dashboard,
        updated_at: null,
      };
    }
    throw error;
  }
}

export async function getWorkspaceDefaults(roleRaw: string): Promise<WorkspaceDefaults> {
  const role = normalizeRole(roleRaw);
  const res = await query(
    `SELECT role, default_landing, density, scope, filters, widget_pins, layout, updated_at
     FROM workspace_role_defaults
     WHERE role = $1
     LIMIT 1`,
    [role]
  );
  const row = res.rows[0] as
    | {
        role: string;
        default_landing: string | null;
        density: string | null;
        scope: Record<string, unknown> | null;
        filters: Record<string, unknown> | null;
        widget_pins: unknown[] | null;
        layout: Record<string, unknown> | null;
        updated_at: string | null;
      }
    | undefined;

  return {
    role,
    default_landing: row?.default_landing ?? "/dashboard",
    density: normalizeDensity(row?.density),
    scope: normalizeObject(row?.scope),
    filters: normalizeObject(row?.filters),
    widget_pins: asStringList(row?.widget_pins),
    layout: normalizeObject(row?.layout),
    updated_at: row?.updated_at ?? null,
  };
}

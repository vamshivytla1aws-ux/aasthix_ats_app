import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/rbac", () => ({ requirePermission: vi.fn(async () => ({ ok: true, access: { user_id: 1, role: "hr" } })) }));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));
vi.mock("bcryptjs", () => ({ default: { hash: vi.fn(async () => "hashed-password") } }));
vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn() }));
import { GET, POST } from "@/app/api/hrms/employees/[id]/login/route";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import bcrypt from "bcryptjs";
const params = { params: { id: "12" } };
const request = () => new Request("http://localhost/test", { method: "POST", body: "{}" });
const expiresAt = "2026-12-15T00:00:00.000Z";
const account = { id: 12, role: "employee", email: "employee@example.test", is_active: true, employment_status: "active", login_ready: false, token_version: 1 };
describe("HR configures employee login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requirePermission).mockResolvedValue({ ok: true, access: { user_id: 1, role: "hr" } } as any);
    vi.mocked(query).mockImplementation(async (sql: string) => ({ rows: sql.startsWith("WITH updated_user") ? [{ ...account, expiresAt }] : [account], rowCount: 1 }));
  });
  it("returns login status without password data", async () => {
    const data = await (await GET(request(), params)).json();
    expect(data).toEqual({ email: account.email, loginReady: false, active: true, loginPath: "/employee/login", expiresAt: null });
  });
  it("hashes the password, invalidates sessions and audits without logging the password", async () => {
    const response = await POST(request(), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ email: account.email, expiresAt, loginPath: "/employee/login" });
    expect(result.password).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(bcrypt.hash).toHaveBeenCalledWith(result.password, 12);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("token_version = COALESCE(token_version, 1) + 1"), [12, "hashed-password", 24, 1, "employee", expect.any(String)]);
    expect(JSON.stringify(vi.mocked(writeAuditLog).mock.calls)).not.toContain(result.password);
  });
  it("cannot reset a staff account through employee setup", async () => {
    vi.mocked(query).mockResolvedValue({ rows: [{ ...account, role: "admin" }], rowCount: 1 });
    expect((await POST(request(), params)).status).toBe(403);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("rejects requests without HR management access", async () => {
    vi.mocked(requirePermission).mockResolvedValue({ ok: false, status: 403, error: "Forbidden" } as any);
    expect((await POST(request(), params)).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
  it("cannot issue passwords for inactive employees", async () => {
    vi.mocked(query).mockResolvedValue({ rows: [{ ...account, employment_status: "resigned" }], rowCount: 1 });
    expect((await POST(request(), params)).status).toBe(409);
    expect(bcrypt.hash).not.toHaveBeenCalled();
  });
});

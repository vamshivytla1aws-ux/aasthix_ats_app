import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const context = vi.hoisted(() => ({ db: null as PGlite | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/db", () => ({
  query: async (sql: string, values?: unknown[]) => {
    const result = await context.db!.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  },
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (key: string) => ({ value: context.cookies.get(key) }) }),
  headers: () => new Headers(),
}));

import { POST as addUser } from "@/app/api/admin/users/route";
import { POST as resetPassword } from "@/app/api/admin/users/password/route";
import { POST as login } from "@/app/api/auth/login/route";
import { GET as currentUser } from "@/app/api/auth/me/route";
import { POST as completeSetup } from "@/app/api/auth/complete-password-setup/route";
import { GET as employeeDirectory } from "@/app/api/hrms/employees/route";
import { passwordSetupCookieName, signAuthToken, tokenCookieName, verifyAuthToken } from "@/lib/auth";
import { generateNewPat, validatePat } from "@/lib/pat";

const email = "sam@example.test";
const newPassword = "a private memorable phrase";
const payload = (body: unknown, headers: Record<string, string> = {}) => new Request("http://localhost", {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});

let loginIpSeq = 0;

function setCookie(name: string, value?: string) {
  if (value) context.cookies.set(name, value);
  else context.cookies.delete(name);
}

async function provision(role = "employee") {
  return addUser(payload({ name: "Sam Example", email: " SAM@example.test ", role }));
}

async function begin(password: string, portal = "employee", next?: string) {
  const response = await login(payload({ email, password, portal, next }, { "x-forwarded-for": `10.0.0.${++loginIpSeq}` }));
  setCookie(tokenCookieName(), response.cookies.get(tokenCookieName())?.value);
  setCookie(passwordSetupCookieName, response.cookies.get(passwordSetupCookieName)?.value);
  return response;
}

describe("temporary password onboarding with PostgreSQL storage", () => {
  beforeAll(async () => {
    vi.stubEnv("JWT_SECRET", "test-only-onboarding-signing-secret");
    vi.stubEnv("WORKSPACE_OWNER_EMAIL", "");
    context.db = new PGlite();
    await context.db.exec(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL, password_hash TEXT, is_active BOOLEAN DEFAULT true, token_version INT DEFAULT 1,
        access_scope TEXT DEFAULT 'own', employment_status TEXT DEFAULT 'active', employee_code TEXT,
        invited_by_user_id INT, first_login_completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE user_permissions (user_id INT, permission_key TEXT, allowed BOOLEAN);
      CREATE TABLE app_audit_events (actor_user_id INT, action TEXT, metadata JSONB);
      CREATE SEQUENCE employee_code_seq START 1001;
    `);
    for (const file of ["0105_personal_access_tokens.sql", "0118_temporary_password_onboarding.sql", "0118_temporary_password_onboarding.sql"]) {
      await context.db.exec(await readFile(`migrations/${file}`, "utf8"));
    }
  }, 20_000);

  beforeEach(async () => {
    context.cookies.clear();
    await context.db!.exec(`TRUNCATE users, app_audit_events RESTART IDENTITY CASCADE;
      INSERT INTO users (full_name, email, role) VALUES ('Owner', 'owner@example.test', 'workspace_owner');`);
    setCookie(tokenCookieName(), await signAuthToken({ user_id: 1, email: "owner@example.test" }));
  });

  afterAll(async () => {
    await context.db?.close();
    vi.unstubAllEnvs();
  });

  it("issues one expiring credential and grants employee access only after replacing it", async () => {
    const created = await provision();
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const credential = await created.json();
    expect(credential).toMatchObject({ email, loginPath: "/employee/login" });
    expect(credential.password).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(Date.parse(credential.expiresAt) - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
    const { rows } = await context.db!.query<{ id: number; password_hash: string; employee_code: string }>(
      "SELECT id, password_hash, employee_code FROM users WHERE email = $1", [email],
    );
    expect(await bcrypt.compare(credential.password, rows[0].password_hash)).toBe(true);
    expect(rows[0].employee_code).toMatch(/^EMP-\d+$/);
    expect((await provision()).status).toBe(409);
    expect((await completeSetup(payload({ password: newPassword, confirmation: newPassword }))).status).toBe(401);

    const signedIn = await begin(credential.password, "employee", "/chat-app");
    expect(await signedIn.json()).toEqual({ requiresPasswordChange: true, setupPath: "/employee/login?setup=1&next=%2Fchat-app" });
    expect(signedIn.cookies.get(tokenCookieName())?.value).toBe("");
    const restricted = context.cookies.get(passwordSetupCookieName)!;
    expect(signedIn.cookies.get(passwordSetupCookieName)).toMatchObject({ httpOnly: true, maxAge: 900 });
    expect((await currentUser()).status).toBe(401);
    expect((await employeeDirectory(new Request("http://localhost/api/hrms/employees"))).status).toBe(401);
    setCookie(tokenCookieName(), restricted);
    expect((await currentUser()).status).toBe(401);
    expect((await completeSetup(payload({ password: credential.password, confirmation: credential.password }))).status).toBe(400);
    expect((await completeSetup(payload({ password: newPassword, confirmation: "different" }))).status).toBe(400);

    const replacement = payload({ password: newPassword, confirmation: newPassword });
    const responses = await Promise.all([completeSetup(replacement), completeSetup(replacement.clone())]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 401]);
    const fullSession = responses.find(response => response.status === 200)!.cookies.get(tokenCookieName())!.value;
    setCookie(tokenCookieName(), fullSession);
    expect(await verifyAuthToken(fullSession)).toMatchObject({ user_id: rows[0].id, token_version: 2 });
    expect((await (await currentUser()).json()).user).toMatchObject({ email, role: "employee" });
    expect((await begin(credential.password)).status).toBe(401);
    expect((await begin(newPassword)).status).toBe(200);
    expect(JSON.stringify((await context.db!.query("SELECT metadata FROM app_audit_events")).rows)).not.toContain(credential.password);
  }, 20_000);

  it("rejects expired passwords and rejects earlier setup sessions after reset or deactivation", async () => {
    const ownerSession = context.cookies.get(tokenCookieName());
    const credential = await (await provision("hr")).json();
    expect(credential.loginPath).toBe("/login");
    expect((await begin(credential.password)).status).toBe(403);
    const pending = await begin(credential.password, "staff");
    expect(pending.status).toBe(200);
    const firstSetup = context.cookies.get(passwordSetupCookieName);
    await context.db!.query("UPDATE users SET temporary_password_expires_at = NOW() - INTERVAL '1 second' WHERE email = $1", [email]);
    const expired = await begin(credential.password, "staff");
    expect(expired.status).toBe(401);
    expect((await expired.json()).error).toContain("expired");
    setCookie(passwordSetupCookieName, firstSetup);
    expect((await completeSetup(payload({ password: newPassword, confirmation: newPassword }))).status).toBe(401);

    setCookie(tokenCookieName(), ownerSession);
    expect((await resetPassword(payload({ user_id: 1 }))).status).toBe(409);
    const renewed = await resetPassword(payload({ user_id: 2 }));
    expect(renewed.status).toBe(200);
    const next = await renewed.json();
    expect(next.password).not.toBe(credential.password);
    setCookie(passwordSetupCookieName, firstSetup);
    expect((await completeSetup(payload({ password: newPassword, confirmation: newPassword }))).status).toBe(401);
    expect((await begin(next.password, "staff")).status).toBe(200);
    await context.db!.query("UPDATE users SET is_active = false WHERE email = $1", [email]);
    expect((await completeSetup(payload({ password: newPassword, confirmation: newPassword }))).status).toBe(401);
  }, 20_000);

  it("requires the owner to provision accounts and rejects privileged roles", async () => {
    expect((await provision("workspace_owner")).status).toBe(400);
    await context.db!.exec("UPDATE users SET role = 'hr' WHERE id = 1");
    expect((await provision("employee")).status).toBe(403);
    setCookie(tokenCookieName());
    expect((await provision("employee")).status).toBe(401);
  });

  it("revokes an established session and API token when the owner resets sign-in", async () => {
    const ownerSession = context.cookies.get(tokenCookieName());
    const { password } = await (await provision("hr")).json();
    expect((await begin(password, "staff")).status).toBe(200);
    const setup = await completeSetup(payload({ password: newPassword, confirmation: newPassword }));
    expect(setup.status).toBe(200);
    const originalSession = setup.cookies.get(tokenCookieName())!.value;
    const { token, token_hash } = generateNewPat();
    await context.db!.query("INSERT INTO personal_access_tokens (user_id, name, token_hash) VALUES (2, 'test token', $1)", [token_hash]);
    expect(await validatePat(token)).toMatchObject({ user_id: 2 });

    setCookie(tokenCookieName(), ownerSession);
    const reset = await resetPassword(payload({ user_id: 2 }));
    expect(reset.status).toBe(200);
    const renewed = await reset.json();
    setCookie(tokenCookieName(), originalSession);
    expect((await currentUser()).status).toBe(401);
    expect((await begin(newPassword, "staff")).status).toBe(401);
    expect((await begin(renewed.password, "staff")).status).toBe(200);
    expect((await completeSetup(payload({ password: newPassword, confirmation: newPassword }))).status).toBe(200);
    expect(await validatePat(token)).toBeNull();
    expect((await currentUser()).status).toBe(401);
  }, 20_000);
});

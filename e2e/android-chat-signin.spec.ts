import { expect, test, type Page } from "@playwright/test";

test.setTimeout(90_000);

async function mockChat(page: Page, sessionStatus: () => number = () => 200) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") {
      const status = sessionStatus();
      await route.fulfill({
        status,
        json: status === 200
          ? { user: { id: 1, role: "employee", full_name: "Chat Tester" }, permissions: { "chat.view": true } }
          : { error: "Test session response" },
      });
    } else {
      await route.fulfill({ json: path === "/api/chat/conversations" ? { conversations: [] } : {} });
    }
  });
}

test("employee sign-in returns to standalone chat", async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await mockChat(page);
  await page.route("**/api/auth/login", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ portal: "employee", next: "/chat-app" });
    await route.fulfill({ headers: { "Set-Cookie": "ats_token=test; Path=/" }, json: { ok: true } });
  });
  await page.goto("/chat-app");
  await page.getByRole("link", { name: "Employee HRMS sign in" }).click();
  await expect(page).toHaveURL(`${origin}/employee/login?next=%2Fchat-app`);
  await page.getByLabel("Email").fill("employee@example.test");
  await page.getByLabel("Password").fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(`${origin}/chat-app`);
  await expect(page.getByText("No conversations yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a conversation" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
});

test("Chat explains a failed session check and supports retry and sign-in", async ({ page, context }) => {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await context.addCookies([{ name: "ats_token", value: "test", url: origin }]);
  let status = 503;
  await mockChat(page, () => status);
  await page.goto("/chat-app");
  await expect(page.getByRole("heading", { name: "Couldn’t check your access" })).toBeVisible();
  status = 200;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  const expiredPage = await context.newPage();
  await mockChat(expiredPage, () => 401);
  await expiredPage.goto(`${origin}/chat-app`);
  await expect(expiredPage.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  await expect(expiredPage.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/login?next=%2Fchat-app");
});

test("first sign-in requires a new password before opening Chat", async ({ page }) => {
  await mockChat(page);
  await page.route("**/api/auth/login", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ next: "/chat-app" });
    await route.fulfill({
      json: { requiresPasswordChange: true, setupPath: "/login?setup=1&next=%2Fchat-app" },
    });
  });
  await page.route("**/api/auth/complete-password-setup", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ password: "fresh-test-password", confirmation: "fresh-test-password" });
    await route.fulfill({ headers: { "Set-Cookie": "ats_token=test; Path=/" }, json: { ok: true } });
  });
  await page.goto("/chat-app");
  await page.getByLabel("Email").fill("new-user@example.test");
  await page.getByLabel("Password").fill("test-temporary-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set your new password" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Messages" })).toHaveCount(0);
  await page.getByLabel("New password", { exact: true }).fill("fresh-test-password");
  await page.getByLabel("Confirm new password", { exact: true }).fill("fresh-test-password");
  await page.getByRole("button", { name: "Set password and continue" }).click();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
});

test("mobile sign-in with existing chats shows the list and returns to it from a conversation", async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 892 });
  await page.addInitScript(() => {
    const storage = window.localStorage;
    const read = storage.getItem.bind(storage);
    const write = storage.setItem.bind(storage);
    Object.defineProperty(Storage.prototype, "getItem", { value: (key: string) => {
      if (key.startsWith("ats_chat_")) throw new DOMException("Storage unavailable", "SecurityError");
      return read(key);
    } });
    Object.defineProperty(Storage.prototype, "setItem", { value: (key: string, value: string) => {
      if (key.startsWith("ats_chat_")) throw new DOMException("Storage unavailable", "QuotaExceededError");
      write(key, value);
    } });
  });
  await mockChat(page);
  await page.route("**/api/auth/login", route => route.fulfill({
    headers: { "Set-Cookie": "ats_token=test; Path=/" }, json: { ok: true },
  }));
  await page.route("**/api/chat/conversations", route => route.fulfill({
    json: { conversations: [{ id: 12, type: "group", name: "QA Chat", members: [] }] },
  }));
  await page.goto("/chat-app");
  await page.getByLabel("Email").fill("employee@example.test");
  await page.getByLabel("Password").fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to conversations" })).toBeHidden();
  await page.getByRole("button", { name: /QA Chat No messages yet/ }).click();
  await expect(page.getByPlaceholder("Type a message")).toBeVisible();
  await page.getByRole("button", { name: "Back to conversations" }).click();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await page.goto("/chat-app?conversation=12");
  await expect(page.getByPlaceholder("Type a message")).toBeVisible();
  await page.getByRole("button", { name: "Back to conversations" }).click();
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
});

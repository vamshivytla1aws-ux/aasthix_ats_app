import { query } from "@/lib/db";

export async function createHrmsNotification(input: {
  userId: number;
  category: string;
  title: string;
  body: string;
  href?: string | null;
}) {
  if (!Number.isSafeInteger(input.userId) || input.userId <= 0) return;
  try {
    await query(
      `INSERT INTO hrms_notifications (user_id, category, title, body, href, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [input.userId, input.category, input.title.slice(0, 140), input.body.slice(0, 500), input.href || null],
    );
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42P01" && code !== "42703") {
      console.warn("[hrms-notifications]", error instanceof Error ? error.message : "insert failed");
    }
  }
}

export async function notifyHrmsApprovers(input: {
  category: string;
  title: string;
  body: string;
  href?: string | null;
  excludeUserId?: number;
}) {
  try {
    const res = await query(
      `SELECT id FROM users
       WHERE COALESCE(is_active, TRUE) = TRUE
         AND COALESCE(employment_status, 'active') = 'active'
         AND LOWER(COALESCE(role, '')) IN ('admin', 'workspace_owner', 'hr')`,
      [],
    );
    await Promise.all(
      res.rows
        .map((r) => Number(r.id))
        .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== input.excludeUserId)
        .map((userId) =>
          createHrmsNotification({
            userId,
            category: input.category,
            title: input.title,
            body: input.body,
            href: input.href,
          }),
        ),
    );
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42P01" && code !== "42703") {
      console.warn("[hrms-notifications]", error instanceof Error ? error.message : "notify failed");
    }
  }
}

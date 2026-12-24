import { redirect } from "next/navigation";
import { getAuthAccess } from "@/lib/rbac";

export const dynamic = "force-dynamic";

/** App root: send employee/hr straight to `/hrms`, everyone else to `/dashboard`. */
export default async function DashboardRootRedirect() {
  const access = await getAuthAccess();
  if (access) {
    const role = String(access.role || "").toLowerCase();
    if (role === "employee" || role === "hr") {
      redirect("/hrms");
    }
  }
  redirect("/dashboard");
}

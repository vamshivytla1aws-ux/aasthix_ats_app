import type { MetadataRoute } from "next";
import { getPublicBaseUrl } from "@/lib/publicUrl";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getPublicBaseUrl().replace(/\/+$/, "");
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/careers", "/careers/job/", "/training"],
        disallow: [
          "/api/",
          "/dashboard",
          "/candidates",
          "/jobs",
          "/pipeline",
          "/clients",
          "/vendors",
          "/interviews",
          "/ai-interviews",
          "/ai-interview/",
          "/chat",
          "/notes",
          "/hrms",
          "/finance",
          "/analytics",
          "/recruitment-intelligence",
          "/recruiter/",
          "/admin",
          "/settings",
          "/screening",
          "/team-calendar",
          "/attendance",
          "/timesheet",
          "/leave",
          "/salary",
          "/alerts",
          "/activity-center",
          "/governance",
          "/audit",
          "/usage",
          "/roadmap",
          "/requisitions",
          "/onboarding/",
          "/client-portal/",
          "/schedule/",
          "/test/",
          "/invite/",
          "/login",
          "/signup",
          "/employee/",
          "/careers/success",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}

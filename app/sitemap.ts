import type { MetadataRoute } from "next";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { listPublicCareersJobs } from "@/lib/careersSeo";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = getPublicBaseUrl().replace(/\/+$/, "");
  const entries: MetadataRoute.Sitemap = [
    {
      url: `${baseUrl}/careers`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.9,
    },
  ];

  try {
    const { jobs } = await listPublicCareersJobs();
    for (const job of jobs) {
      const parsed = job.created_at ? new Date(job.created_at) : new Date();
      entries.push({
        url: `${baseUrl}/careers/job/${job.id}`,
        lastModified: Number.isNaN(parsed.getTime()) ? new Date() : parsed,
        changeFrequency: "daily",
        priority: 0.8,
      });
    }
  } catch (err) {
    console.error("sitemap job query failed", err);
  }

  return entries;
}

import { NextResponse } from "next/server";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { buildJobFeedXml, listPublicCareersJobs, sanitizeFeedSource } from "@/lib/careersSeo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const formatParam = (url.searchParams.get("format") || "indeed").trim().toLowerCase();
    const format = formatParam === "rss" ? "rss" : "indeed";
    const source = sanitizeFeedSource(
      url.searchParams.get("source"),
      format === "rss" ? "rss" : "indeed"
    );

    const { jobs } = await listPublicCareersJobs();
    const xml = buildJobFeedXml({
      jobs,
      baseUrl: getPublicBaseUrl(),
      format,
      source,
    });

    return new NextResponse(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=900, stale-while-revalidate=1800",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("GET /api/careers/feed.xml failed", error);
    return new NextResponse(
      '<?xml version="1.0" encoding="UTF-8"?><source><error>Feed temporarily unavailable</error></source>',
      {
        status: 500,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }
}

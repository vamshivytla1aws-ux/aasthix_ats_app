import { query } from "@/lib/db";
import { getCareersPublisherUserId } from "@/lib/careersPublisher";
import { APP_CONFIG } from "@/lib/config";
import type { PublicCareersJob } from "@/lib/careersPublicJob";

export async function listPublicCareersJobs(): Promise<{
  configured: boolean;
  jobs: PublicCareersJob[];
}> {
  const publisherId = getCareersPublisherUserId();
  if (publisherId == null) {
    return { configured: false, jobs: [] };
  }

  const result = await query(
    `
    SELECT
      j.id,
      j.title,
      COALESCE(NULLIF(j.company, ''), 'AASTHIX') AS company,
      COALESCE(NULLIF(j.location, ''), 'Location not specified') AS location,
      COALESCE(j.status, 'Open') AS status,
      COALESCE(j.open_positions, 0) AS open_positions,
      NULLIF(j.employment_type, '') AS employment_type,
      j.description,
      NULLIF(j.experience_requirement, '') AS experience_requirement,
      j.created_at,
      j.created_by_user_id
    FROM jobs j
    WHERE j.created_by_user_id = $1
      AND j.open_positions IS NOT NULL
      AND j.open_positions > 0
      AND lower(trim(j.status)) LIKE '%open%'
    ORDER BY j.created_at DESC NULLS LAST, j.id DESC
    `,
    [publisherId]
  );

  return { configured: true, jobs: result.rows as PublicCareersJob[] };
}

export function mapEmploymentTypeToSchema(
  raw: string | null | undefined
): "FULL_TIME" | "PART_TIME" | "CONTRACTOR" | "INTERN" | "TEMPORARY" | "OTHER" {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "FULL_TIME";
  if (v.includes("intern")) return "INTERN";
  if (v.includes("contract") || v.includes("freelance") || v.includes("consult")) return "CONTRACTOR";
  if (v.includes("part")) return "PART_TIME";
  if (v.includes("temp")) return "TEMPORARY";
  if (v.includes("full") || v.includes("perm")) return "FULL_TIME";
  return "OTHER";
}

export function isRemoteJob(
  location: string | null | undefined,
  employmentType?: string | null,
  description?: string | null
): boolean {
  const loc = String(location || "").toLowerCase();
  if (/\b(remote|work\s*from\s*home|wfh|telecommute|anywhere)\b/.test(loc)) return true;
  const emp = String(employmentType || "").toLowerCase();
  if (/\bremote\b/.test(emp)) return true;
  const desc = String(description || "").slice(0, 400).toLowerCase();
  return /\b100%\s*remote\b|\bfully\s*remote\b/.test(desc);
}

export function parseJobLocation(location: string | null | undefined): {
  city: string;
  region?: string;
  country: string;
} {
  const raw = String(location || "").trim();
  if (!raw || raw.toLowerCase() === "location not specified") {
    return { city: "Hyderabad", region: "Telangana", country: "IN" };
  }
  const parts = raw
    .split(/[,/|-]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const city = parts[0] || "Hyderabad";
  const last = parts[parts.length - 1]?.toLowerCase() || "";
  const isIndia =
    last === "india" ||
    last === "in" ||
    /\b(hyderabad|bengaluru|bangalore|chennai|mumbai|pune|delhi|gurgaon|gurugram|noida|kolkata|ahmedabad|kochi|jaipur|telangana|karnataka|maharashtra|tamil nadu)\b/i.test(
      raw
    );
  const country = isIndia ? "IN" : parts.length >= 3 && parts[2].length === 2 ? parts[2].toUpperCase() : "IN";
  const region = parts.length >= 2 && parts[1].toLowerCase() !== "india" && parts[1].toLowerCase() !== "in" ? parts[1] : undefined;
  return { city, region, country };
}

export function buildJobApplyUrl(baseUrl: string, jobId: number, utmSource?: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const url = new URL(`/careers/job/${jobId}`, `${cleanBase}/`);
  if (utmSource) {
    const safeSource = sanitizeFeedSource(utmSource);
    url.searchParams.set("utm_source", safeSource);
    url.searchParams.set("utm_medium", "job_feed");
  }
  return url.toString();
}

export function sanitizeFeedSource(raw: string | null | undefined, fallback = "indeed"): string {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "")
    .slice(0, 40);
  return cleaned || fallback;
}

function stripTagsToPlainText(input: string | null | undefined): string {
  return String(input || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildJobPostingJsonLd(job: PublicCareersJob, baseUrl: string): Record<string, unknown> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const applyUrl = buildJobApplyUrl(cleanBase, job.id);
  const postedDate = job.created_at ? new Date(job.created_at) : new Date();
  const safePosted = Number.isNaN(postedDate.getTime()) ? new Date() : postedDate;

  // Keep validThrough comfortably in the future for currently open jobs so Google never drops active roles.
  const minValid = new Date(Date.now() + 30 * 86_400_000);
  const postedPlus90 = new Date(safePosted.getTime() + 90 * 86_400_000);
  const validThrough = (postedPlus90 > minValid ? postedPlus90 : minValid).toISOString();

  const plainDesc = stripTagsToPlainText(job.description);
  const fallbackDesc = [job.title, job.company, job.location, job.employment_type, job.experience_requirement]
    .filter(Boolean)
    .join(" — ");

  const remote = isRemoteJob(job.location, job.employment_type, job.description);
  const parsedLoc = parseJobLocation(job.location);

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org/",
    "@type": "JobPosting",
    title: job.title,
    description: plainDesc || fallbackDesc,
    identifier: {
      "@type": "PropertyValue",
      name: job.company || APP_CONFIG.appName,
      value: `JOB-${job.id}`,
    },
    datePosted: safePosted.toISOString(),
    validThrough,
    employmentType: mapEmploymentTypeToSchema(job.employment_type),
    hiringOrganization: {
      "@type": "Organization",
      name: job.company || APP_CONFIG.appName,
      sameAs: cleanBase,
      logo: `${cleanBase}${APP_CONFIG.brandLogoSrc}`,
    },
    directApply: true,
    url: applyUrl,
  };

  if (remote) {
    schema.jobLocationType = "TELECOMMUTE";
    schema.applicantLocationRequirements = {
      "@type": "Country",
      name: parsedLoc.country === "IN" ? "India" : parsedLoc.country,
    };
  } else {
    schema.jobLocation = {
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        addressLocality: parsedLoc.city,
        ...(parsedLoc.region ? { addressRegion: parsedLoc.region } : {}),
        addressCountry: parsedLoc.country,
      },
    };
  }

  return schema;
}

/**
 * Safely serialize JSON-LD for inline <script type="application/ld+json">,
 * escaping `<` to prevent `</script>` breakout / XSS.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

export function escapeXml(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapCdata(value: string | null | undefined): string {
  return `<![CDATA[${String(value ?? "").replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
}

export function buildJobFeedXml(params: {
  jobs: PublicCareersJob[];
  baseUrl: string;
  format?: "indeed" | "rss";
  source?: string;
}): string {
  const cleanBase = params.baseUrl.replace(/\/+$/, "");
  const format = params.format === "rss" ? "rss" : "indeed";
  const utmSource = sanitizeFeedSource(params.source, format === "rss" ? "rss" : "indeed");
  const nowRfc = new Date().toUTCString();

  if (format === "rss") {
    const items = params.jobs
      .map((job) => {
        const applyUrl = buildJobApplyUrl(cleanBase, job.id, utmSource);
        const pubDate = job.created_at ? new Date(job.created_at) : new Date();
        const safeDate = Number.isNaN(pubDate.getTime()) ? nowRfc : pubDate.toUTCString();
        const plainDesc = stripTagsToPlainText(job.description) || `${job.title} at ${job.company} (${job.location})`;
        return [
          "    <item>",
          `      <title>${wrapCdata(job.title)}</title>`,
          `      <link>${escapeXml(applyUrl)}</link>`,
          `      <guid isPermaLink="true">${escapeXml(buildJobApplyUrl(cleanBase, job.id))}</guid>`,
          `      <pubDate>${escapeXml(safeDate)}</pubDate>`,
          `      <category>${wrapCdata(job.employment_type || "Full Time")}</category>`,
          `      <description>${wrapCdata(plainDesc)}</description>`,
          "    </item>",
        ].join("\n");
      })
      .join("\n");

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0">',
      "  <channel>",
      `    <title>${wrapCdata(`${APP_CONFIG.appName} Open Jobs`)}</title>`,
      `    <link>${escapeXml(`${cleanBase}/careers`)}</link>`,
      `    <description>${wrapCdata(`Open roles published by ${APP_CONFIG.appName}`)}</description>`,
      `    <lastBuildDate>${escapeXml(nowRfc)}</lastBuildDate>`,
      items,
      "  </channel>",
      "</rss>",
    ].join("\n");
  }

  // Standard aggregator XML (<source><job>...) compatible with Indeed / Glassdoor / Jooble / Talent.com
  const jobNodes = params.jobs
    .map((job) => {
      const applyUrl = buildJobApplyUrl(cleanBase, job.id, utmSource);
      const postedDate = job.created_at ? new Date(job.created_at) : new Date();
      const safeDate = Number.isNaN(postedDate.getTime()) ? nowRfc : postedDate.toUTCString();
      const parsedLoc = parseJobLocation(job.location);
      const remote = isRemoteJob(job.location, job.employment_type, job.description);
      const plainDesc = stripTagsToPlainText(job.description) || `${job.title} at ${job.company} (${job.location})`;

      return [
        "  <job>",
        `    <title>${wrapCdata(job.title)}</title>`,
        `    <date>${wrapCdata(safeDate)}</date>`,
        `    <referencenumber>${wrapCdata(`JOB-${job.id}`)}</referencenumber>`,
        `    <url>${wrapCdata(applyUrl)}</url>`,
        `    <company>${wrapCdata(job.company || APP_CONFIG.appName)}</company>`,
        `    <city>${wrapCdata(parsedLoc.city)}</city>`,
        `    <state>${wrapCdata(parsedLoc.region || "")}</state>`,
        `    <country>${wrapCdata(parsedLoc.country)}</country>`,
        `    <remote>${remote ? "Yes" : "No"}</remote>`,
        `    <jobtype>${wrapCdata(job.employment_type || "Full Time")}</jobtype>`,
        ...(job.experience_requirement ? [`    <experience>${wrapCdata(job.experience_requirement)}</experience>`] : []),
        `    <description>${wrapCdata(plainDesc)}</description>`,
        "  </job>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<source>",
    `  <publisher>${escapeXml(APP_CONFIG.appName)}</publisher>`,
    `  <publisherurl>${escapeXml(`${cleanBase}/careers`)}</publisherurl>`,
    `  <lastBuildDate>${escapeXml(nowRfc)}</lastBuildDate>`,
    jobNodes,
    "</source>",
  ].join("\n");
}

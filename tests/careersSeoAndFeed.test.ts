import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildJobApplyUrl,
  buildJobFeedXml,
  buildJobPostingJsonLd,
  escapeXml,
  isRemoteJob,
  mapEmploymentTypeToSchema,
  parseJobLocation,
  sanitizeFeedSource,
  serializeJsonLd,
} from "@/lib/careersSeo";
import robots from "@/app/robots";
import type { PublicCareersJob } from "@/lib/careersPublicJob";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

const SAMPLE_JOB: PublicCareersJob = {
  id: 42,
  title: 'Senior React Engineer </script><script>alert("xss")</script>',
  company: "Aasthix Talent",
  location: "Hyderabad, Telangana, India",
  status: "Open",
  open_positions: 2,
  employment_type: "Full Time",
  description: "<p>Build great web apps & scale systems ]]> cleanly.</p>",
  experience_requirement: "4-7 years",
  created_at: "2026-12-20T10:00:00.000Z",
};

describe("Careers SEO, JobPosting JSON-LD, sitemap, robots & XML feed", () => {
  it("maps employment types, detects remote roles, and parses Indian locations", () => {
    expect(mapEmploymentTypeToSchema("Full Time")).toBe("FULL_TIME");
    expect(mapEmploymentTypeToSchema("Contract / Freelance")).toBe("CONTRACTOR");
    expect(mapEmploymentTypeToSchema("Part-time")).toBe("PART_TIME");
    expect(mapEmploymentTypeToSchema("Internship")).toBe("INTERN");
    expect(mapEmploymentTypeToSchema("Temporary")).toBe("TEMPORARY");

    expect(isRemoteJob("Remote - India")).toBe(true);
    expect(isRemoteJob("Hyderabad", "Full Time - Remote")).toBe(true);
    expect(isRemoteJob("Hyderabad, Telangana")).toBe(false);

    expect(parseJobLocation("Hyderabad, Telangana, India")).toEqual({
      city: "Hyderabad",
      region: "Telangana",
      country: "IN",
    });
    expect(parseJobLocation("Bengaluru")).toEqual({
      city: "Bengaluru",
      region: undefined,
      country: "IN",
    });
  });

  it("builds valid Google-for-Jobs JSON-LD and escapes script breakouts", () => {
    const ld = buildJobPostingJsonLd(SAMPLE_JOB, "https://app.aasthix.com");
    expect(ld["@type"]).toBe("JobPosting");
    expect(ld.employmentType).toBe("FULL_TIME");
    expect(ld.directApply).toBe(true);
    expect(ld.url).toBe("https://app.aasthix.com/careers/job/42");
    expect((ld.identifier as { value: string }).value).toBe("JOB-42");
    expect(ld.jobLocation).toEqual({
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        addressLocality: "Hyderabad",
        addressRegion: "Telangana",
        addressCountry: "IN",
      },
    });
    expect(new Date(String(ld.validThrough)).getTime()).toBeGreaterThan(Date.now());

    const serialized = serializeJsonLd(ld);
    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script\\u003e");

    const remoteLd = buildJobPostingJsonLd(
      { ...SAMPLE_JOB, location: "Remote, India" },
      "https://app.aasthix.com"
    );
    expect(remoteLd.jobLocationType).toBe("TELECOMMUTE");
    expect(remoteLd.jobLocation).toBeUndefined();
  });

  it("builds safe Indeed and RSS XML feeds with UTM attribution and CDATA escaping", () => {
    expect(sanitizeFeedSource("LinkedIn!@# Ads")).toBe("linkedinads");
    expect(buildJobApplyUrl("https://app.aasthix.com/", 42, "indeed")).toBe(
      "https://app.aasthix.com/careers/job/42?utm_source=indeed&utm_medium=job_feed"
    );
    expect(escapeXml(`A & B < "C">`)).toBe("A &amp; B &lt; &quot;C&quot;&gt;");

    const indeedXml = buildJobFeedXml({
      jobs: [SAMPLE_JOB],
      baseUrl: "https://app.aasthix.com",
      format: "indeed",
      source: "indeed",
    });
    expect(indeedXml).toContain("<source>");
    expect(indeedXml).toContain("<referencenumber><![CDATA[JOB-42]]></referencenumber>");
    expect(indeedXml).toContain("utm_source=indeed&utm_medium=job_feed");
    expect(indeedXml).toContain("]]]]><![CDATA[>");

    const rssXml = buildJobFeedXml({
      jobs: [SAMPLE_JOB],
      baseUrl: "https://app.aasthix.com",
      format: "rss",
      source: "linkedin",
    });
    expect(rssXml).toContain('<rss version="2.0">');
    expect(rssXml).toContain("<item>");
    expect(rssXml).toContain("utm_source=linkedin&amp;utm_medium=job_feed");
  });

  it("configures robots.ts to expose only public career pages and protect private ATS routes", () => {
    const cfg = robots();
    const rules = Array.isArray(cfg.rules) ? cfg.rules[0] : cfg.rules;
    expect(rules.allow).toContain("/careers");
    expect(rules.allow).toContain("/careers/job/");
    expect(rules.disallow).toContain("/api/");
    expect(rules.disallow).toContain("/candidates");
    expect(rules.disallow).toContain("/finance");
    expect(rules.disallow).toContain("/hrms");
    expect(String(cfg.sitemap)).toMatch(/\/sitemap\.xml$/);
  });

  it("wires JSON-LD, canonical URL, noindex for closed jobs, and feed links cleanly", () => {
    const page = read("app/careers/job/[id]/page.tsx");
    expect(page).toContain("application/ld+json");
    expect(page).toContain("buildJobPostingJsonLd");
    expect(page).toContain("serializeJsonLd");
    expect(page).toContain("canonical: canonicalUrl");
    expect(page).toContain("index: false");

    const feed = read("app/api/careers/feed.xml/route.ts");
    expect(feed).toContain("application/xml; charset=utf-8");
    expect(feed).toContain("max-age=900");

    const hub = read("components/CareersHubCard.tsx");
    expect(hub).toContain("/sitemap.xml");
    expect(hub).toContain("/api/careers/feed.xml");
  });
});

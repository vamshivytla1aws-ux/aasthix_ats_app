import type { Metadata } from "next";
import Link from "next/link";
import SingleJobCareersPage from "@/components/careers/SingleJobCareersPage";
import CareersSiteHeader from "@/components/careers/CareersSiteHeader";
import CareersSiteFooter from "@/components/careers/CareersSiteFooter";
import { getPublicCareersJob } from "@/lib/careersPublicJob";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { buildJobApplyUrl, buildJobPostingJsonLd, serializeJsonLd } from "@/lib/careersSeo";
import { parsePositiveInt } from "@/lib/security";

export const dynamic = "force-dynamic";

function metadataForUnavailable(): Metadata {
  return {
    title: "Job not available | Careers",
    description: "This job link is no longer accepting applications.",
    robots: {
      index: false,
      follow: false,
    },
  };
}

export async function generateMetadata(
  { params }: { params: Promise<{ id: string }> }
): Promise<Metadata> {
  const resolved = await params;
  const jobId = parsePositiveInt(resolved.id);
  if (!jobId) return metadataForUnavailable();

  const data = await getPublicCareersJob(jobId);
  if (!data.job) return metadataForUnavailable();

  const canonicalUrl = buildJobApplyUrl(getPublicBaseUrl(), data.job.id);
  const title = `${data.job.title} | ${data.job.company} Careers`;
  const description = [
    data.job.location,
    data.job.employment_type,
    data.job.experience_requirement,
  ]
    .filter(Boolean)
    .join(" • ");

  return {
    title,
    description: description || "Explore the role details and apply directly.",
    alternates: {
      canonical: canonicalUrl,
    },
    robots: {
      index: true,
      follow: true,
    },
    openGraph: {
      title,
      description: description || "Explore the role details and apply directly.",
      url: canonicalUrl,
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: description || "Explore the role details and apply directly.",
    },
  };
}

export default async function SingleJobPage(
  { params }: { params: Promise<{ id: string }> }
) {
  const resolved = await params;
  const jobId = parsePositiveInt(resolved.id);
  const data = jobId
    ? await getPublicCareersJob(jobId)
    : { configured: true, job: null };

  if (!data.configured) {
    return (
      <div className="flex min-h-screen flex-col bg-[#09090b] text-[#fafafa]">
        <CareersSiteHeader secondaryLink={{ label: "View all open jobs", href: "/careers" }} />
        <main className="flex flex-1 items-center justify-center px-6 py-20">
          <div className="max-w-lg rounded-3xl border border-[#27272a] bg-[#121214] p-10 text-center">
            <h1 className="font-display text-2xl font-bold text-[#fafafa]">Careers portal not configured</h1>
            <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
              This public job page is not available yet. Please try again later.
            </p>
          </div>
        </main>
        <CareersSiteFooter />
      </div>
    );
  }

  if (!data.job) {
    return (
      <div className="flex min-h-screen flex-col bg-[#09090b] text-[#fafafa]">
        <CareersSiteHeader secondaryLink={{ label: "View all open jobs", href: "/careers" }} />
        <main className="flex flex-1 items-center justify-center px-6 py-20">
          <div className="max-w-lg rounded-3xl border border-[#27272a] bg-[#121214] p-10 text-center">
            <h1 className="font-display text-2xl font-bold text-[#fafafa]">Job no longer available</h1>
            <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
              This public job link is closed or no longer accepting applications.
            </p>
            <Link
              href="/careers"
              className="mt-7 inline-flex h-11 items-center justify-center rounded-full bg-[#2563eb] px-7 text-sm font-semibold text-white transition hover:bg-[#1d4ed8] hover:shadow-[0_0_20px_rgba(37,99,235,0.3)]"
            >
              View other open jobs
            </Link>
          </div>
        </main>
        <CareersSiteFooter />
      </div>
    );
  }

  const jsonLd = buildJobPostingJsonLd(data.job, getPublicBaseUrl());

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <SingleJobCareersPage job={data.job} />
    </>
  );
}

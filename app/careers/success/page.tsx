import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import CareersSiteHeader from "@/components/careers/CareersSiteHeader";
import CareersSiteFooter from "@/components/careers/CareersSiteFooter";

export const dynamic = "force-dynamic";

export default function CareersSuccessPage({
  searchParams,
}: {
  searchParams: { title?: string };
}) {
  // Next.js App Router already URL-decodes searchParams; avoid unsafe decodeURIComponent crashes.
  const rawTitle = typeof searchParams?.title === "string" ? searchParams.title.trim() : "";
  const title = rawTitle.slice(0, 200);

  return (
    <div className="flex min-h-screen flex-col bg-[#09090b] text-[#fafafa]">
      <CareersSiteHeader secondaryLink={{ label: "View all open jobs", href: "/careers" }} />

      <main className="flex flex-1 flex-col items-center justify-center px-5 py-20 text-center">
        <div className="max-w-md rounded-3xl border border-[#27272a] bg-[#121214] p-10">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-[#10b981]/30 bg-[#10b981]/10 text-[#10b981]">
            <CheckCircle2 className="h-9 w-9" />
          </div>
          <h1 className="mt-6 font-display text-2xl font-bold text-[#fafafa]">Thank you for your application</h1>
          <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
            We have received your application
            {title ? (
              <>
                {" "}
                for <span className="font-semibold text-[#fafafa]">{title}</span>
              </>
            ) : null}
            . Our recruiting team will review your profile and reach out if there is a strong match.
          </p>
          <p className="mt-4 text-xs text-[#71717a]">
            If email confirmation is enabled on the server, you will receive an acknowledgment shortly.
          </p>
          <Link
            href="/careers"
            className="mt-8 inline-flex h-11 items-center justify-center rounded-full bg-[#2563eb] px-7 text-sm font-semibold text-white transition hover:bg-[#1d4ed8] hover:shadow-[0_0_20px_rgba(37,99,235,0.3)]"
          >
            Back to Open Roles
          </Link>
        </div>
      </main>

      <CareersSiteFooter />
    </div>
  );
}

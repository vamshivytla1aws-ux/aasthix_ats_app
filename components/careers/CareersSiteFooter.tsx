import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

const COMPANY_LINKS = [
  { label: "Services", href: "https://www.aasthix.com/services", external: true },
  { label: "Our Work", href: "https://www.aasthix.com/work", external: true },
  { label: "About Us", href: "https://www.aasthix.com/about", external: true },
  { label: "Careers", href: "/careers", external: false, badge: "Hiring" },
  { label: "Contact", href: "https://www.aasthix.com/contact", external: true },
];

const EXPERTISE_LINKS = [
  { label: "Digital Experience", href: "https://www.aasthix.com/services/digital-experience" },
  { label: "Custom Software", href: "https://www.aasthix.com/services/custom-software" },
  { label: "AI & Automation", href: "https://www.aasthix.com/services/ai-automation" },
  { label: "Enterprise Platforms", href: "https://www.aasthix.com/services/enterprise-platforms" },
  { label: "Cloud & Engineering", href: "https://www.aasthix.com/services/cloud-engineering" },
  { label: "Talent Solutions", href: "https://www.aasthix.com/services/talent-solutions" },
];

export default function CareersSiteFooter() {
  return (
    <footer className="relative mt-auto overflow-hidden bg-[#1e1e24]">
      <div className="absolute left-0 top-0 h-px w-full bg-gradient-to-r from-transparent via-[#2563eb]/60 to-transparent opacity-70" />
      <div className="mx-auto max-w-7xl px-5 pb-12 pt-20 md:px-10">
        <div className="mb-16 grid grid-cols-1 gap-12 md:grid-cols-2 lg:grid-cols-12 lg:gap-8">
          <div className="space-y-6 lg:col-span-4">
            <h2 className="flex items-center gap-2 font-display text-3xl font-bold tracking-tighter text-[#fafafa]">
              <span>AASTHIX</span>
              <span className="h-1.5 w-1.5 rounded-full bg-[#2563eb]" />
            </h2>
            <p className="max-w-sm text-sm leading-relaxed text-[#a1a1aa]">
              We engineer premium digital experiences, custom software, and AI-powered enterprise platforms for modern
              businesses.
            </p>
            <div className="pt-2">
              <a
                href="https://www.aasthix.com/contact?interest=project"
                className="group inline-flex items-center text-sm font-semibold text-[#fafafa] transition-colors hover:text-[#2563eb]"
              >
                Start a conversation
                <ArrowUpRight className="ml-1 h-4 w-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
              </a>
            </div>
          </div>

          <div className="space-y-5 lg:col-span-2">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#fafafa]">Company</h3>
            <ul className="space-y-3">
              {COMPANY_LINKS.map((item) => (
                <li key={item.label}>
                  {item.external ? (
                    <a
                      href={item.href}
                      className="block text-sm text-[#a1a1aa] transition-colors hover:text-[#fafafa]"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <Link
                      href={item.href}
                      className="flex items-center text-sm text-[#a1a1aa] transition-colors hover:text-[#fafafa]"
                    >
                      {item.label}
                      {item.badge ? (
                        <span className="ml-2 rounded-sm bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-white/80">
                          {item.badge}
                        </span>
                      ) : null}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-5 lg:col-span-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#fafafa]">Expertise</h3>
            <ul className="space-y-3">
              {EXPERTISE_LINKS.map((item) => (
                <li key={item.label}>
                  <a
                    href={item.href}
                    className="block text-sm text-[#a1a1aa] transition-colors hover:text-[#fafafa]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-5 lg:col-span-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#fafafa]">Headquarters</h3>
            <address className="space-y-1.5 text-sm not-italic text-[#a1a1aa]">
              <p>Unit No. 114, Manjeera Trinity Corporate, JNTU Hitech City Road, Kukatpally</p>
              <p>Hyderabad, Telangana 500072</p>
              <p>IN</p>
              <div className="space-y-2 pt-3">
                <a
                  href="mailto:contact@aasthix.com"
                  className="block truncate transition-colors hover:text-[#fafafa]"
                >
                  contact@aasthix.com
                </a>
                <a href="tel:+919573543933" className="block transition-colors hover:text-[#fafafa]">
                  +91 9573543933
                </a>
              </div>
            </address>
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-4 border-t border-white/10 pt-8 text-xs text-[#a1a1aa] md:flex-row">
          <p>© {new Date().getFullYear()} Aasthix. All rights reserved. · Powered by Aasthix Talent ATS</p>
          <div className="flex gap-6">
            <a href="https://www.aasthix.com/privacy" className="transition-colors hover:text-[#fafafa]">
              Privacy Policy
            </a>
            <a href="https://www.aasthix.com/terms" className="transition-colors hover:text-[#fafafa]">
              Terms of Service
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}

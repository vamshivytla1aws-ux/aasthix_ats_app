"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";

type CareersSiteHeaderProps = {
  onBrandNavigate?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  secondaryLink?: {
    label: string;
    href: string;
  };
};

const NAV_ITEMS = [
  { label: "Services", href: "https://www.aasthix.com/services", external: true },
  { label: "Our Work", href: "https://www.aasthix.com/work", external: true },
  { label: "About", href: "https://www.aasthix.com/about", external: true },
  { label: "Careers", href: "/careers", active: true, external: false },
  { label: "Contact", href: "https://www.aasthix.com/contact", external: true },
];

export default function CareersSiteHeader({
  onBrandNavigate,
  secondaryLink,
}: CareersSiteHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    onBrandNavigate?.(e);
    if (!e.defaultPrevented) {
      setMenuOpen(false);
    }
  };

  return (
    <header
      className={`sticky top-0 z-40 transition-colors duration-300 ${
        scrolled
          ? "border-b border-[#27272a] bg-[#09090b]/90 backdrop-blur-md"
          : "border-b border-[#27272a]/50 bg-[#09090b]/80 backdrop-blur-sm"
      }`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-4 md:px-10">
        <a
          href="https://www.aasthix.com"
          onClick={handleLinkClick}
          aria-label="Aasthix Home"
          className="group relative z-50 flex items-center gap-2 rounded-md font-display text-2xl font-bold tracking-tighter text-[#fafafa] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
        >
          <span>AASTHIX</span>
          <span className="h-1.5 w-1.5 rounded-full bg-[#2563eb] transition-transform duration-300 group-hover:scale-150" />
        </a>

        <nav className="hidden items-center gap-7 lg:flex" aria-label="Main Navigation">
          {NAV_ITEMS.map((item) =>
            item.external ? (
              <a
                key={item.label}
                href={item.href}
                onClick={handleLinkClick}
                className="relative py-1.5 text-sm font-semibold text-[#a1a1aa] transition-colors duration-200 hover:text-[#fafafa]"
              >
                {item.label}
              </a>
            ) : (
              <Link
                key={item.label}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                onClick={handleLinkClick}
                className="relative py-1.5 text-sm font-semibold text-[#fafafa]"
              >
                {item.label}
                <span className="absolute -bottom-0.5 left-0 right-0 h-0.5 rounded-full bg-[#2563eb]" />
              </Link>
            )
          )}

          {secondaryLink ? (
            <Link
              href={secondaryLink.href}
              onClick={handleLinkClick}
              className="ml-2 inline-flex h-10 items-center justify-center whitespace-nowrap rounded-md border border-[#27272a] bg-transparent px-4 text-sm font-medium text-[#fafafa] transition-all duration-200 hover:border-white/20 hover:bg-white/5"
            >
              {secondaryLink.label}
            </Link>
          ) : (
            <Link
              href="/login"
              onClick={handleLinkClick}
              className="ml-2 inline-flex h-10 items-center justify-center whitespace-nowrap rounded-md border border-[#27272a] bg-[#121214] px-4 text-sm font-semibold text-[#fafafa] transition-all duration-200 hover:border-[#2563eb]/60 hover:bg-[#1e1e24]"
            >
              Recruiter sign in
            </Link>
          )}
        </nav>

        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          aria-label={menuOpen ? "Close Menu" : "Open Menu"}
          aria-expanded={menuOpen}
          aria-controls="careers-mobile-menu"
          className="relative z-50 grid h-10 w-10 place-items-center rounded-md text-[#fafafa] transition hover:bg-white/5 lg:hidden"
        >
          {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      <div
        id="careers-mobile-menu"
        role="dialog"
        aria-modal="true"
        aria-label="Mobile Navigation"
        aria-hidden={!menuOpen}
        className={`fixed inset-0 z-40 flex flex-col bg-[#09090b]/95 pt-20 backdrop-blur-md transition-all duration-300 lg:hidden ${
          menuOpen
            ? "visible opacity-100 pointer-events-auto"
            : "invisible opacity-0 pointer-events-none"
        }`}
      >
        <nav className="flex flex-1 flex-col justify-center gap-5 px-8 py-6" aria-label="Mobile main navigation">
          <a
            href="https://www.aasthix.com"
            onClick={handleLinkClick}
            className="font-display text-3xl font-bold tracking-tight text-[#a1a1aa] transition hover:pl-2 hover:text-[#fafafa]"
          >
            Home
          </a>
          {NAV_ITEMS.map((item) =>
            item.external ? (
              <a
                key={item.label}
                href={item.href}
                onClick={handleLinkClick}
                className="font-display text-3xl font-bold tracking-tight text-[#a1a1aa] transition hover:pl-2 hover:text-[#fafafa]"
              >
                {item.label}
              </a>
            ) : (
              <Link
                key={item.label}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                onClick={handleLinkClick}
                className="border-l-4 border-[#2563eb] pl-4 font-display text-3xl font-bold tracking-tight text-[#fafafa]"
              >
                {item.label}
              </Link>
            )
          )}
        </nav>

        <div className="border-t border-[#27272a] bg-[#121214]/80 p-6">
          {secondaryLink ? (
            <Link
              href={secondaryLink.href}
              onClick={handleLinkClick}
              className="inline-flex h-12 w-full items-center justify-center rounded-full border border-[#27272a] bg-transparent px-6 text-sm font-semibold text-[#fafafa] transition hover:bg-white/5"
            >
              {secondaryLink.label}
            </Link>
          ) : (
            <Link
              href="/login"
              onClick={handleLinkClick}
              className="inline-flex h-12 w-full items-center justify-center rounded-full bg-[#2563eb] px-6 text-sm font-semibold text-white transition hover:bg-[#1d4ed8]"
            >
              Recruiter sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

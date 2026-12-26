"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Briefcase,
  Building2,
  Check,
  Copy,
  Mail,
  MapPin,
  Phone,
  UserRound,
  X,
} from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";

export type MemberProfile = {
  id: number;
  full_name: string;
  email: string;
  role: string | null;
  phone: string | null;
  work_location: string | null;
  department: string | null;
  designation: string | null;
  employment_type: string | null;
  employment_status: string | null;
  manager_name: string | null;
  manual_presence: string | null;
};

type MemberProfileModalProps = {
  userId: number | null;
  fallbackName?: string;
  avatarClassName?: string;
  onClose: () => void;
};

function getInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatRole(role: string | null | undefined) {
  if (!role) return "";
  return role
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[#27272a] bg-[#09090b] text-[#a1a1aa] transition hover:border-[#2563eb]/60 hover:text-[#fafafa]"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-[#10b981]" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

export default function MemberProfileModal({
  userId,
  fallbackName = "Team member",
  avatarClassName = "bg-[#2563eb]",
  onClose,
}: MemberProfileModalProps) {
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) {
      setProfile(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProfile(null);

    apiFetchJson<{ profile: MemberProfile }>(`/api/chat/users/${userId}/profile`)
      .then((res) => {
        if (!cancelled) setProfile(res.profile);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load profile details right now.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [userId, onClose]);

  const displayName = profile?.full_name || fallbackName;
  const presence = (profile?.manual_presence || "available").toLowerCase();
  const isBusy = presence === "busy";
  const subtitle = [profile?.designation || formatRole(profile?.role), profile?.department]
    .filter(Boolean)
    .join(" · ");

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {userId ? (
        <motion.div
          className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex items-end justify-center sm:items-center sm:p-5"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <button
            type="button"
            aria-label="Close profile"
            onClick={onClose}
            className="absolute inset-0 bg-black/75 backdrop-blur-sm"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={`${displayName} profile`}
            initial={{ opacity: 0, y: 36, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: "spring", damping: 28, stiffness: 320 }}
            className="relative z-10 w-full max-w-md overflow-hidden rounded-t-3xl border border-[#27272a] bg-[#121214] text-[#fafafa] shadow-2xl sm:rounded-3xl"
          >
            {/* Header banner matching www.aasthix.com obsidian + blue accent */}
            <div className="relative border-b border-[#27272a] bg-[#09090b] px-6 pb-6 pt-6">
              <div className="pointer-events-none absolute -right-12 -top-12 h-40 w-40 rounded-full bg-[#2563eb]/20 blur-[60px]" />
              <div className="relative flex items-start justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="relative shrink-0">
                    <div
                      className={`grid h-16 w-16 place-items-center rounded-2xl text-xl font-bold text-white shadow-lg ring-1 ring-white/15 ${avatarClassName}`}
                    >
                      {getInitials(displayName)}
                    </div>
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-full border-2 border-[#09090b] ${
                        isBusy ? "bg-amber-500" : "bg-[#10b981]"
                      }`}
                    />
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate font-display text-xl font-bold tracking-tight text-[#fafafa]">
                      {displayName}
                    </h3>
                    {subtitle ? (
                      <p className="mt-0.5 truncate text-xs text-[#a1a1aa]">{subtitle}</p>
                    ) : null}
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[#27272a] bg-[#121214] px-2.5 py-0.5 text-[11px] font-medium text-[#d4d4d8]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${isBusy ? "bg-amber-500" : "bg-[#10b981]"}`}
                      />
                      {isBusy ? "Busy" : "Available"}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="rounded-xl p-2 text-[#a1a1aa] transition hover:bg-white/10 hover:text-[#fafafa]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="max-h-[65vh] overflow-y-auto px-6 py-5">
              {loading ? (
                <div className="space-y-3">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-14 animate-pulse rounded-2xl bg-[#18181b]" />
                  ))}
                </div>
              ) : error ? (
                <div className="rounded-2xl border border-[#ef4444]/35 bg-[#ef4444]/10 px-4 py-3 text-sm text-red-200">
                  {error}
                </div>
              ) : profile ? (
                <div className="space-y-2.5">
                  <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-[#71717a]">
                    Contact &amp; Details
                  </p>

                  {/* Email */}
                  <div className="flex items-center gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#2563eb]/15 text-[#60a5fa]">
                      <Mail className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-medium text-[#71717a]">Email</p>
                      {profile.email ? (
                        <a
                          href={`mailto:${profile.email}`}
                          className="block truncate text-sm font-medium text-[#fafafa] transition hover:text-[#60a5fa]"
                        >
                          {profile.email}
                        </a>
                      ) : (
                        <p className="text-sm text-[#71717a]">Not added yet</p>
                      )}
                    </div>
                    {profile.email ? <CopyButton value={profile.email} label="email" /> : null}
                  </div>

                  {/* Phone */}
                  <div className="flex items-center gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#10b981]/15 text-[#34d399]">
                      <Phone className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-medium text-[#71717a]">Phone number</p>
                      {profile.phone?.trim() ? (
                        <a
                          href={`tel:${profile.phone.trim()}`}
                          className="block truncate text-sm font-medium text-[#fafafa] transition hover:text-[#34d399]"
                        >
                          {profile.phone.trim()}
                        </a>
                      ) : (
                        <p className="text-sm text-[#71717a]">Not added yet</p>
                      )}
                    </div>
                    {profile.phone?.trim() ? <CopyButton value={profile.phone.trim()} label="phone number" /> : null}
                  </div>

                  {/* Address / Work location */}
                  <div className="flex items-center gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-[#d4d4d8]">
                      <MapPin className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-medium text-[#71717a]">Address / Location</p>
                      <p className={`text-sm font-medium ${profile.work_location?.trim() ? "text-[#fafafa]" : "text-[#71717a]"}`}>
                        {profile.work_location?.trim() || "Not added yet"}
                      </p>
                    </div>
                    {profile.work_location?.trim() ? (
                      <CopyButton value={profile.work_location.trim()} label="location" />
                    ) : null}
                  </div>

                  {/* Organization details */}
                  {profile.department || profile.designation || profile.employment_type || profile.manager_name ? (
                    <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {profile.department ? (
                        <div className="rounded-2xl border border-[#27272a] bg-[#09090b] px-3.5 py-2.5">
                          <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[#71717a]">
                            <Building2 className="h-3 w-3" />
                            Department
                          </p>
                          <p className="mt-1 truncate text-xs font-semibold text-[#fafafa]">{profile.department}</p>
                        </div>
                      ) : null}
                      {profile.employment_type ? (
                        <div className="rounded-2xl border border-[#27272a] bg-[#09090b] px-3.5 py-2.5">
                          <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[#71717a]">
                            <Briefcase className="h-3 w-3" />
                            Type
                          </p>
                          <p className="mt-1 truncate text-xs font-semibold text-[#fafafa]">{profile.employment_type}</p>
                        </div>
                      ) : null}
                      {profile.manager_name ? (
                        <div className="rounded-2xl border border-[#27272a] bg-[#09090b] px-3.5 py-2.5 sm:col-span-2">
                          <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[#71717a]">
                            <UserRound className="h-3 w-3" />
                            Reports to
                          </p>
                          <p className="mt-1 truncate text-xs font-semibold text-[#fafafa]">{profile.manager_name}</p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex justify-end border-t border-[#27272a] bg-[#09090b] px-6 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-full border border-[#27272a] bg-transparent px-6 text-sm font-semibold text-[#fafafa] transition hover:border-white/20 hover:bg-white/5"
              >
                Close
              </button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}

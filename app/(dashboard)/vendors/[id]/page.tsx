import { redirect } from "next/navigation";

type SearchParams = Record<string, string | string[] | undefined>;

export default function LegacyVendorPage({ params, searchParams }: { params: { id: string }; searchParams: SearchParams }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, entry);
  }
  const suffix = query.size ? `?${query}` : "";
  redirect(`/clients/${encodeURIComponent(params.id)}${suffix}`);
}

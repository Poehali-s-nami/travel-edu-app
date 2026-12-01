"use client";

import { Search } from "lucide-react";

function normalizeSearch(value: string) {
  return value.trim().toLocaleLowerCase("ru").replace(/ё/g, "е");
}

export function matchesAdminSearch(query: string, ...fields: Array<string | undefined>) {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  const text = normalizeSearch(fields.filter(Boolean).join(" "));
  return terms.every((term) => text.includes(term));
}

export function AdminListSearch({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return <label className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 focus-within:ring-2 focus-within:ring-orange-300">
    <Search size={16} aria-hidden="true" className="shrink-0 text-slate-400" />
    <input type="search" aria-label={label} placeholder={label} value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
      className="min-w-0 w-full bg-transparent text-sm font-normal text-slate-900 outline-none" />
  </label>;
}

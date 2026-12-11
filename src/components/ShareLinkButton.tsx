"use client";

import { useState } from "react";
import { Check, Share2 } from "lucide-react";
import { contentLink } from "@/lib/content-link";

export function ShareLinkButton({ target, title }: { target: Parameters<typeof contentLink>[1]; title: string }) {
  const [copied, setCopied] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  async function share() {
    const url = contentLink(window.location.origin, target);
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setManualUrl("");
    } catch {
      try {
        if (!navigator.share) throw new Error("Share unavailable");
        await navigator.share({ title, url });
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) setManualUrl(url);
      }
    }
  }

  return <div className="min-w-0 space-y-1">
    <button type="button" onClick={() => void share()}
      className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-orange-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-600">
      {copied ? <Check size={16} aria-hidden /> : <Share2 size={16} aria-hidden />}
      <span aria-live="polite">{copied ? "Ссылка скопирована" : "Поделиться"}</span>
    </button>
    {manualUrl ? <input aria-label="Ссылка для копирования" className="block w-full min-w-0 rounded-md border border-slate-300 px-2 py-1 text-sm"
      readOnly value={manualUrl} onFocus={(event) => event.currentTarget.select()} /> : null}
  </div>;
}

"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { Play } from "lucide-react";

export function VideoPoster({ title, coverUrl, children }: {
  title: string;
  coverUrl?: string;
  children: (requestedPlayback: boolean) => ReactNode;
}) {
  const [started, setStarted] = useState(false);
  if (!coverUrl || started) return children(started);

  return (
    <button type="button" aria-label={`Воспроизвести: ${title}`} onClick={() => setStarted(true)}
      className="group relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-orange-400">
      <Image src={coverUrl} alt="" fill unoptimized sizes="(min-width: 1024px) 960px, 100vw" className="object-contain" />
      <span className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-slate-950/80 text-white shadow transition group-hover:bg-orange-600 sm:h-20 sm:w-20">
        <Play size={32} className="ml-0.5" aria-hidden="true" fill="currentColor" />
      </span>
    </button>
  );
}

"use client";

import { CalendarDays, X } from "lucide-react";
import { courseAccessDate, courseAccessEnd } from "@/lib/access-expiry";
import { setProgramBlockGrant, type ProgramBlock, type ProgramBlockGrant } from "@/lib/program-blocks";

export function ProgramBlockGrants({ programId, blocks, tracks, grants, onChange }: {
  programId: string;
  blocks: ProgramBlock[];
  tracks: Array<{ id: string; title: string }>;
  grants: ProgramBlockGrant[];
  onChange: (grants: ProgramBlockGrant[]) => void;
}) {
  return <section aria-label="Сроки доступа по блокам" className="min-w-0 space-y-3">
    {!blocks.length ? <p className="text-sm text-slate-500">Нет блоков для назначения.</p> : null}
    {blocks.map((block) => {
      const title = tracks.find((track) => track.id === block.trackId)?.title ?? "Трек недоступен";
      const grant = grants.find((item) => item.programId === programId && item.trackId === block.trackId);
      const clearLabel = block.accessMode === "audience" ? "Убрать персональный срок" : "Отозвать доступ";
      return <div key={block.trackId} className="flex items-end gap-2">
        <label className="min-w-0 flex-1 text-sm font-medium text-slate-700">
          <span className="block break-words">{title}</span>
          <input type="date" aria-label={`Доступ до: ${title}`} value={courseAccessDate(grant?.expiresAtMs)}
            onChange={(event) => {
              const date = event.target.value;
              const expiresAt = date ? courseAccessEnd(date) : null;
              onChange(setProgramBlockGrant(grants, programId, block.trackId, expiresAt));
            }}
            className="mt-1 block w-full min-w-0 rounded-md border border-slate-200 px-2 py-2 text-sm" />
        </label>
        <button type="button" disabled={!grant} aria-label={`${clearLabel}: ${title}`} title={clearLabel}
          onClick={() => onChange(setProgramBlockGrant(grants, programId, block.trackId, null))}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-700 disabled:opacity-35">
          {grant ? <X size={16} aria-hidden /> : <CalendarDays size={16} aria-hidden />}
        </button>
      </div>;
    })}
  </section>;
}

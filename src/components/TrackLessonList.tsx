"use client";

import { CheckCircle2, FileText, Info, LoaderCircle } from "lucide-react";
import { getTrackEntries } from "@/lib/track-content";
import type { Material, TrackInfoBlock } from "@/types/material";

type ListedMaterial = Pick<Material, "id" | "title" | "description" | "type">;

export function TrackLessonList<T extends ListedMaterial>({ materials, materialIds, infoBlocks, completed, pending, onOpen }: {
  materials: T[];
  materialIds?: string[];
  infoBlocks?: TrackInfoBlock[];
  completed: ReadonlySet<string>;
  pending?: ReadonlySet<string>;
  onOpen: (material: T) => void;
}) {
  let position = 0;
  return <ol aria-label="Программа обучения" className="space-y-3">
    {getTrackEntries({ materialIds: materialIds ?? materials.map(({ id }) => id), infoBlocks }, materials).map((entry) => {
      if (entry.kind === "info") return <li key={`info-${entry.block.id}`}>
        <aside className="flex gap-3 rounded-lg border border-orange-200 bg-orange-50 p-4">
          <Info size={22} aria-hidden className="shrink-0 text-orange-600" />
          <div className="min-w-0 flex-1 break-words">
            <h3 className="text-sm font-semibold text-slate-950">{entry.block.title}</h3>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-600">
              {entry.block.text.split(/(https?:\/\/[^\s<>]+)/g).map((part, index) =>
                /^https?:\/\//.test(part) ? <a key={index} href={part} target="_blank" rel="noopener noreferrer"
                  className="break-all text-orange-700 underline">{part}</a> : part)}
            </p>
          </div>
        </aside>
      </li>;
      const { material } = entry;
      const done = completed.has(material.id);
      const saving = pending?.has(material.id);
      const file = material.type === "file";
      return <li key={material.id}>
        <button type="button" onClick={() => onOpen(material)}
          className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition hover:border-orange-300 hover:bg-orange-50 focus-visible:outline-orange-600 sm:gap-4 sm:p-4 ${
            file ? "border-orange-200 bg-orange-50" : done ? "border-emerald-100 bg-emerald-50/50" : "border-slate-200 bg-white"
          }`}>
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#ea6a00] text-sm font-semibold text-white">
            {++position}
          </span>
          {file ? <FileText size={24} aria-hidden className="mt-0.5 shrink-0 text-orange-600" /> : null}
          <span className="min-w-0 flex-1">
            {file ? <span className="mb-1 block text-xs font-medium text-orange-800">Материал для скачивания</span> : null}
            <span className="block break-words text-sm font-semibold text-slate-950">{material.title}</span>
            {material.description ? <span className="mt-1 block break-words text-sm leading-6 text-slate-600">{material.description}</span> : null}
            {done || saving ? <span className={`mt-1 inline-flex items-center gap-1.5 text-xs font-semibold ${done ? "text-emerald-700" : "text-slate-600"}`}>
              {done ? <CheckCircle2 size={14} aria-hidden /> : <LoaderCircle size={14} className="animate-spin" aria-hidden />}
              {done ? "Изучено" : "Сохраняем…"}
            </span> : null}
          </span>
        </button>
      </li>;
    })}
  </ol>;
}

"use client";

import { useRef, useState } from "react";
import { ArrowRight, ChevronRight, LockKeyhole, X } from "lucide-react";
import type { programBlockTeaser } from "@/lib/program-blocks";

type BlockTeaser = ReturnType<typeof programBlockTeaser>;

export function ProgramBlockList({ blocks, onOpen }: {
  blocks: BlockTeaser[];
  onOpen: (trackId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [lockedTitle, setLockedTitle] = useState("");
  return <>
    {!blocks.length ? <p className="text-sm text-slate-500">В программе пока нет блоков.</p> : null}
    <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Блоки программы">
      {blocks.map((block, index) => <li key={block.trackId}
        className={`flex min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 ${block.available ? "bg-white" : "bg-slate-50"}`}>
        <div className="relative flex aspect-[16/9] items-center justify-center overflow-hidden bg-slate-100">
          {block.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt="" src={block.coverUrl} loading="lazy"
              className={`h-full w-full object-cover ${block.available ? "" : "opacity-70"}`} />
          ) : <div className="text-3xl font-semibold text-slate-400">{index + 1}</div>}
          {!block.available ? <span className="absolute bottom-3 left-3 inline-flex items-center gap-2 rounded-md bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-800">
            <LockKeyhole size={15} aria-hidden /> Не входит в доступ
          </span> : null}
        </div>
        <div className="flex flex-1 flex-col gap-3 p-4">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 break-words text-base font-semibold text-slate-950">{index + 1}. {block.title}</h3>
          </div>
          <p className="break-words text-sm leading-5 text-slate-600">{block.description}</p>
          <details className="group text-sm text-slate-700">
            <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 font-medium hover:border-orange-300 hover:bg-orange-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600 [&::-webkit-details-marker]:hidden">
              <ChevronRight size={16} aria-hidden className="shrink-0 transition-transform group-open:rotate-90" />
              Программа · {block.lessons.length} уроков
            </summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              {block.lessons.map((lesson, position) => <li key={position} className="break-words">{lesson.title}</li>)}
            </ol>
          </details>
          <div className="mt-auto pt-1">
            <button type="button" onClick={() => {
              if (block.available) onOpen(block.trackId);
              else {
                setLockedTitle(block.title);
                dialog.current?.showModal();
              }
            }} aria-label={`Открыть: ${block.title}`}
              className="inline-flex min-h-10 items-center gap-2 rounded-md bg-orange-700 px-3 py-2 text-sm font-semibold text-white hover:bg-orange-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600">
              {block.available ? <><ArrowRight size={16} aria-hidden /> Открыть блок</> : <><LockKeyhole size={16} aria-hidden /> Как открыть</>}
            </button>
          </div>
        </div>
      </li>)}
    </ol>
    <dialog ref={dialog} aria-label="Блок закрыт"
      className="m-auto w-[min(90vw,24rem)] rounded-lg border border-slate-200 p-4 shadow-lg backdrop:bg-black/30">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 break-words text-base font-semibold">{lockedTitle}</h3>
        <button type="button" aria-label="Закрыть" title="Закрыть" onClick={() => dialog.current?.close()}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-slate-100"><X size={16} aria-hidden /></button>
      </div>
      <p className="mt-2 text-sm text-slate-700">Чтобы открыть блок, обратитесь к куратору.</p>
    </dialog>
  </>;
}

"use client";

import { ExternalLink, LockKeyhole, Share2, X } from "lucide-react";
import { TrackLessonList } from "@/components/TrackLessonList";
import type { LearningTrack, Material } from "@/types/material";

type TrackModalProps = {
  track: LearningTrack | null;
  materials: Material[];
  completedMaterialIds: Set<string>;
  onClose: () => void;
  onOpenMaterial: (material: Material) => void;
  onOpenTest?: (url: string) => void;
  preview?: boolean;
};

async function shareLink(url: string, title: string) {
  if (navigator.share) {
    await navigator.share({ title, url });
    return;
  }

  await navigator.clipboard?.writeText(url);
}

export function TrackModal({
  track,
  materials,
  completedMaterialIds,
  onClose,
  onOpenMaterial,
  onOpenTest,
  preview = false
}: TrackModalProps) {
  if (!track) {
    return null;
  }

  const byId = new Map(materials.map((material) => [material.id, material]));
  const orderedMaterials = track.materialIds
    .map((id) => byId.get(id))
    .filter((material): material is Material => Boolean(material));
  const completedCount = orderedMaterials.filter((material) =>
    completedMaterialIds.has(material.id)
  ).length;
  const isTrackCompleted =
    orderedMaterials.length > 0 && completedCount === orderedMaterials.length;

  const shareUrl =
    typeof window === "undefined"
      ? ""
      : `${window.location.origin}${window.location.pathname}?track=${track.id}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-0 sm:p-4">
      <div className="flex h-[100dvh] w-full max-w-4xl flex-col overflow-hidden bg-white shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 p-4 sm:gap-4 sm:p-5">
          <div className="max-h-[35dvh] min-w-0 overflow-y-auto pr-1 sm:max-h-none sm:overflow-visible sm:pr-0">
            <p className="mb-1 text-sm font-medium text-orange-600">
              {preview ? "Предпросмотр · Обучающий трек" : "Обучающий трек"}
            </p>
            <h2 className="break-words text-xl font-semibold leading-tight text-slate-950">
              {track.title}
            </h2>
            <p className="mt-2 max-w-3xl break-words text-sm leading-6 text-slate-500">
              {track.description}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="shrink-0 rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X size={20} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5">
          <TrackLessonList materials={orderedMaterials} materialIds={track.materialIds} infoBlocks={track.infoBlocks}
            completed={completedMaterialIds} onOpen={onOpenMaterial} />
        </div>

        <div className="flex shrink-0 flex-col gap-3 border-t border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0">
            <p className="mt-1 text-xs font-medium text-slate-500">
              Завершено материалов: {completedCount} из {orderedMaterials.length}
            </p>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            {track.testUrl ? (
              <button
                type="button"
                onClick={() => onOpenTest?.(track.testUrl ?? "")}
                disabled={!isTrackCompleted}
                className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition sm:min-h-0 ${
                  isTrackCompleted
                    ? "bg-[#ea6a00] text-white hover:bg-[#d85f00]"
                    : "cursor-not-allowed bg-slate-100 text-slate-400"
                }`}
              >
                {isTrackCompleted ? (
                  <ExternalLink size={16} />
                ) : (
                  <LockKeyhole size={16} />
                )}
                Перейти к тестированию
              </button>
            ) : null}
            {!preview ? <button
              type="button"
              onClick={() => void shareLink(shareUrl, track.title)}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:border-[#ea6a00]/30 hover:bg-orange-50 hover:text-[#ea6a00] sm:min-h-0"
            >
              <Share2 size={16} />
              Поделиться
            </button> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

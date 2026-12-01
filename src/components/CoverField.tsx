"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ImagePlus, X } from "lucide-react";
import { COVER_FORMAT_MESSAGE, isStoredCoverUrl, MAX_COVER_BYTES } from "@/lib/cover-image";
import { uploadCover } from "@/lib/video-client";

export function CoverField({ label, value, onChange, onBusy }: {
  label: string;
  value: string;
  onChange: (url: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  async function upload(file?: File) {
    if (!file || active.current) return;
    setError("");
    if (!file.size || file.size > MAX_COVER_BYTES) {
      setError(COVER_FORMAT_MESSAGE);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    onBusy(true);
    try {
      const result = await uploadCover(file, controller.signal);
      if (!isStoredCoverUrl(result.url)) throw new Error("Хранилище вернуло некорректный адрес.");
      if (!controller.signal.aborted) onChange(result.url);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось загрузить обложку.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
        onBusy(false);
      }
    }
  }

  return <div className="min-w-0 space-y-2 text-sm">
    <label className="block font-medium text-slate-700">{label}
      <input value={value} placeholder="Ссылка на изображение" disabled={busy}
        onChange={(event) => { setError(""); onChange(event.target.value); }}
        className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm disabled:opacity-60" />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <label className={`inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 font-medium focus-within:ring-2 ${busy ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
        <ImagePlus size={16} aria-hidden="true" /> {busy ? "Загружаем…" : "Загрузить обложку"}
        <input type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" disabled={busy} className="sr-only"
          onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void upload(file); }} />
      </label>
      {busy ? <button type="button" aria-label="Отменить загрузку обложки" title="Отменить загрузку обложки"
        className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-200" onClick={() => active.current?.abort()}>
        <X size={16} aria-hidden="true" />
      </button> : null}
    </div>
    {isStoredCoverUrl(value) ? <div className="relative aspect-video w-32 overflow-hidden rounded-md border border-slate-200">
      <Image src={value} alt="Предпросмотр обложки" fill unoptimized sizes="128px" className="object-cover" />
    </div> : null}
    {error ? <p role="alert" className="text-red-700">{error}</p> : null}
  </div>;
}

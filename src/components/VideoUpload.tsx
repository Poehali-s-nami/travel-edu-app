"use client";
import { useEffect, useRef, useState } from "react";
import { RotateCcw, Upload, X } from "lucide-react";
import { videoRequest } from "@/lib/video-client";
import { isValidVideoSize, VIDEO_UPLOAD_SIZE_MESSAGE } from "@/lib/video-reference";

export function VideoUpload({ uploaded, onBusy, onChange }: {
  uploaded: boolean;
  onBusy: (busy: boolean) => void;
  onChange: (ref: string) => void;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  async function upload(file?: File) {
    if (!file || active.current) return;
    setError("");
    setPendingFile(null);
    if (!/\.mp4$/i.test(file.name) || !isValidVideoSize(file.size)) {
      setError(VIDEO_UPLOAD_SIZE_MESSAGE);
      return;
    }
    const controller = new AbortController();
    setPendingFile(file);
    active.current = controller;
    onBusy(true);
    setProgress(0);
    try {
      const { url, reference } = await videoRequest<{ url: string; reference: string }>(
        "/admin/video-upload", { size: file.size }, controller.signal
      );
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        controller.signal.throwIfAborted();
        controller.signal.addEventListener("abort", abort, { once: true });
        xhr.addEventListener("loadend", () => controller.signal.removeEventListener("abort", abort));
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) setProgress(Math.min(99, Math.round(event.loaded / event.total * 100)));
        };
        xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Хранилище отклонило загрузку."));
        xhr.onerror = () => reject(new Error("Загрузка не удалась. Проверьте соединение."));
        xhr.onabort = () => reject(new Error("Загрузка отменена."));
        xhr.open("PUT", url);
        xhr.setRequestHeader("Content-Type", "video/mp4");
        xhr.send(file);
      });
      if (!controller.signal.aborted) {
        onChange(reference);
        setPendingFile(null);
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось загрузить видео.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(null);
        onBusy(false);
      }
    }
  }

  return <div className="space-y-2 text-sm md:col-span-2">
    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 font-semibold focus-within:ring-2">
      <Upload size={16} aria-hidden /> {uploaded ? "Заменить MP4" : "Загрузить MP4"}
      <input type="file" accept="video/mp4,.mp4" disabled={progress !== null} className="sr-only"
        onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void upload(file); }} />
    </label>
    {progress !== null && <div className="flex items-center gap-3">
      <progress className="min-w-0 flex-1" aria-label="Загрузка видео" value={progress} max={100} />
      <span className="tabular-nums">{progress}%</span>
      <button type="button" title="Отменить загрузку" aria-label="Отменить загрузку"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-slate-200"
        onClick={() => active.current?.abort()}><X size={16} aria-hidden /></button>
    </div>}
    {pendingFile && progress === null && <button type="button" onClick={() => void upload(pendingFile)}
      className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2">
      <RotateCcw size={16} aria-hidden /> Повторить загрузку
    </button>}
    {uploaded && progress === null && <p>MP4 загружен. <button type="button" onClick={() => onChange("")} className="underline">Убрать из карточки</button></p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </div>;
}

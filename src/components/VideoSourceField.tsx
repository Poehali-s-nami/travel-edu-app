"use client";

import { VideoUpload } from "@/components/VideoUpload";
import { videoObjectKey, type VideoSource } from "@/lib/video-reference";

export function VideoSourceField({
  source, value, uploading, error, onSourceChange, onChange, onBusy
}: {
  source: VideoSource;
  value: string;
  uploading: boolean;
  error: string;
  onSourceChange: (source: VideoSource) => void;
  onChange: (value: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const pilotEnabled = process.env.NEXT_PUBLIC_VIDEO_PILOT === "1";
  const fieldClass = "mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 disabled:opacity-50";

  return <div className="space-y-3 md:col-span-2">
    {pilotEnabled && <label className="block text-sm font-medium text-slate-700">
      Источник видео
      <select value={source} disabled={uploading} className={fieldClass}
        onChange={(event) => onSourceChange(event.currentTarget.value === "file" ? "file" : "link")}>
        <option value="link">Ссылка на видео</option>
        <option value="file">Загрузить файл</option>
      </select>
    </label>}
    {source === "file" ? (
      pilotEnabled ? <VideoUpload uploaded={Boolean(videoObjectKey(value))} onBusy={onBusy} onChange={onChange} />
        : <p className="text-sm text-slate-700">MP4 загружен</p>
    ) : <label className="block text-sm font-medium text-slate-700">
      Ссылка на видео
      <input type="url" value={value} placeholder="https://…" required className={fieldClass}
        onChange={(event) => onChange(event.currentTarget.value)} />
    </label>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}

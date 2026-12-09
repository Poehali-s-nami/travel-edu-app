"use client";
import { useEffect, useRef, useState } from "react";
import { videoRequest } from "@/lib/video-client";
import { AdaptiveVideo } from "@/components/AdaptiveVideo";

export function PrivateVideoPlayer({ id, title, poster, autoPlay }: {
  id: string; title: string; poster?: string; autoPlay?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [adaptiveUrl, setAdaptiveUrl] = useState("");
  const position = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    void videoRequest<{ url: string; adaptiveUrl?: string }>("/v1/video-playback", { materialId: id }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) { setAdaptiveUrl(result.adaptiveUrl ?? ""); setUrl(result.url); }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось открыть видео.");
      });
    return () => controller.abort();
  }, [id, attempt]);

  if (error) return <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center">
    <p>{error}</p>
    <button type="button" className="underline" onClick={() => { setError(""); setUrl(""); setAttempt((count) => count + 1); }}>Повторить</button>
  </div>;
  if (!url) return <p role="status" className="p-4">Загружаем видео…</p>;
  if (adaptiveUrl) return <AdaptiveVideo url={url} adaptiveUrl={adaptiveUrl} title={title} poster={poster} autoPlay={autoPlay}
    onLoadedMetadata={(video) => { if (position.current > 0) { video.currentTime = position.current; position.current = 0; } }}
    onError={(video) => {
      position.current = video.currentTime;
      setError("Не удалось продолжить просмотр. Проверьте подключение и обновите доступ к видео.");
    }} />;
  return <video src={url} poster={poster} autoPlay={autoPlay} aria-label={title} controls controlsList="nodownload" playsInline preload="metadata"
    className="h-full w-full bg-black"
    onContextMenu={(event) => event.preventDefault()}
    onLoadedMetadata={(event) => { if (position.current > 0) event.currentTarget.currentTime = position.current; }}
    onError={(event) => {
      position.current = event.currentTarget.currentTime;
      setError("Не удалось продолжить просмотр. Проверьте подключение и обновите доступ к видео.");
    }} />;
}

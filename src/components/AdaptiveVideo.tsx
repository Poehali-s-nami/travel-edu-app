"use client";

import { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";

export function AdaptiveVideo({ url, adaptiveUrl, title, poster, autoPlay, onError, onLoadedMetadata }: {
  url: string; adaptiveUrl?: string; title: string; poster?: string; autoPlay?: boolean;
  onError?: (video: HTMLVideoElement) => void; onLoadedMetadata?: (video: HTMLVideoElement) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<{ index: number; height: number }[]>([]);
  const [quality, setQuality] = useState(-1);
  const [fallback, setFallback] = useState(false);
  const restore = useRef(0);
  const resume = useRef(false);

  useEffect(() => {
    const element = video.current;
    if (!element || !adaptiveUrl || fallback) return;
    let mounted = true;
    let player: Hls | null = null;
    const fallBackToMp4 = () => {
      if (!mounted) return;
      restore.current = element.currentTime;
      resume.current = !element.paused;
      setFallback(true);
    };
    void import("hls.js").then(({ default: Hls }) => {
      if (!mounted) return;
      if (!Hls.isSupported()) {
        if (element.canPlayType("application/vnd.apple.mpegurl")) element.src = adaptiveUrl;
        else fallBackToMp4();
        return;
      }
      player = new Hls();
      engine.current = player;
      player.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
        setLevels(data.levels.map((level, index) => ({ index, height: level.height })));
      });
      player.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) fallBackToMp4(); });
      player.loadSource(adaptiveUrl);
      player.attachMedia(element);
    }).catch(fallBackToMp4);
    return () => { mounted = false; player?.destroy(); engine.current = null; };
  }, [adaptiveUrl, fallback]);

  return <div className="relative h-full w-full">
    <video key={adaptiveUrl && !fallback ? "adaptive" : "mp4"} ref={video} src={!adaptiveUrl || fallback ? url : undefined} poster={poster} autoPlay={autoPlay}
      aria-label={title} controls controlsList="nodownload" playsInline preload="metadata" className="h-full w-full bg-black"
      onContextMenu={(event) => event.preventDefault()} onLoadedMetadata={(event) => {
        const element = event.currentTarget;
        if (restore.current > 0 && Number.isFinite(element.duration)) element.currentTime = Math.min(restore.current, element.duration);
        if (resume.current) void element.play().catch(() => {});
        onLoadedMetadata?.(element);
      }} onError={(event) => {
        if (adaptiveUrl && !fallback) {
          restore.current = event.currentTarget.currentTime;
          resume.current = !event.currentTarget.paused;
          setFallback(true);
        } else onError?.(event.currentTarget);
      }} />
    {levels.length > 1 && !fallback ? <label className="absolute right-2 top-2 flex items-center gap-1 rounded-md bg-black/80 px-2 py-1 text-xs font-medium text-white sm:right-3 sm:top-3">
      Качество
      <select value={quality} onChange={(event) => {
        const level = Number(event.target.value);
        setQuality(level);
        if (engine.current) engine.current.nextLevel = level;
      }} className="rounded border border-white/60 bg-black px-1 py-1 text-white">
        <option value={-1}>Авто</option>
        {levels.map(({ index, height }) => <option value={index} key={index}>{height}p</option>)}
      </select>
    </label> : null}
  </div>;
}

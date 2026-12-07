"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ExternalLink } from "lucide-react";
import { ProgramBlockList } from "@/components/ProgramBlockList";
import { VideoPoster } from "@/components/VideoPoster";
import { coverImageSrc } from "@/lib/cover-image";
import type { programBlockTeaser } from "@/lib/program-blocks";
import { videoRequest } from "@/lib/video-client";
import { getYouTubeEmbedUrl, withEmbedAutoplay } from "@/lib/youtube";

type Summary = { id: string; title: string; description: string; coverUrl: string };
type Overview = { program: Summary; blocks: ReturnType<typeof programBlockTeaser>[] };
type Block = { id: string; title: string; lessons: { id: string; title: string; completed: boolean }[] };
type Lesson = { id: string; title: string; description: string; source: "private-video" | "link"; type: "video" | "file"; url: string; coverUrl?: string; expiresAtMs: number | null };
const button = "inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-left text-sm font-medium text-slate-800 hover:bg-orange-50";

export function ProgramCatalog() {
  const [items, setItems] = useState<Summary[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [block, setBlock] = useState<Block | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void videoRequest<{ programs: Summary[] }>("/v1/programs", { action: "list" }, controller.signal)
      .then(({ programs }) => { if (!controller.signal.aborted) setItems(programs); })
      .catch(() => {});
    return () => { controller.abort(); request.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!lesson?.expiresAtMs) return;
    let timer: number;
    const check = () => {
      const wait = lesson.expiresAtMs! - Date.now();
      if (wait > 0) timer = window.setTimeout(check, Math.min(wait, 2_147_483_647));
      else {
        setLesson(null);
        setBlock(null);
        setError("Чтобы открыть блок, обратитесь к куратору.");
      }
    };
    check();
    return () => window.clearTimeout(timer);
  }, [lesson]);

  async function load<T>(payload: object, apply: (result: T) => void) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setLoading(true);
    try {
      const result = await videoRequest<T>("/v1/programs", payload, controller.signal);
      if (!controller.signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось открыть программу.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  if (!items.length) return null;
  const videoHost = lesson?.type === "video" && lesson.source === "link" ? new URL(lesson.url).hostname : "";
  const embed = lesson && ["youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com", "player.vimeo.com"].includes(videoHost)
    ? getYouTubeEmbedUrl(lesson.url) : null;
  const cover = coverImageSrc(lesson?.coverUrl);
  const completed = lesson && block?.lessons.some((item) => item.id === lesson.id && item.completed);
  return <section className="space-y-4 border-b border-slate-200 pb-5" aria-label="Учебные программы">
    {overview ? <>
      <button type="button" className={button} onClick={() => {
        request.current?.abort();
        setLoading(false);
        setError("");
        if (lesson) setLesson(null);
        else if (block) setBlock(null);
        else setOverview(null);
      }}><ArrowLeft size={16} aria-hidden />{lesson ? "К урокам" : block ? "К блокам" : "Все программы"}</button>
      <h2 className="break-words text-lg font-semibold">{lesson?.title ?? block?.title ?? overview.program.title}</h2>
      {lesson ? <>
        <p className="whitespace-pre-wrap break-words text-sm text-slate-600">{lesson.description}</p>
        {lesson.type === "video" ? <div className="aspect-video overflow-hidden rounded-lg bg-black">
          <VideoPoster key={JSON.stringify([lesson.id, lesson.url, cover])} title={lesson.title} coverUrl={cover}>
            {(started) => lesson.source === "private-video"
              ? <video src={lesson.url} poster={cover} autoPlay={started} controls controlsList="nodownload"
                preload="metadata" playsInline aria-label={lesson.title} className="h-full w-full bg-black"
                onContextMenu={(event) => event.preventDefault()} />
              : embed ? <iframe src={started ? withEmbedAutoplay(embed) : embed} className="h-full w-full"
                  title={lesson.title} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />
              : <div className="flex h-full items-center justify-center"><a className={button} href={lesson.url}
                  target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden /> Открыть видео</a></div>}
          </VideoPoster>
        </div> : <a className={button} href={lesson.url} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden /> Открыть материал</a>}
        {block ? <div>
          <button type="button" className={button + " disabled:opacity-60"} disabled={loading || completed === true} onClick={() => {
            void load<{ materialId: string; completed: boolean }>({
              action: "complete", programId: overview.program.id, trackId: block.id, materialId: lesson.id,
            }, (result) => {
              if (!result.completed) return;
              setBlock((current) => current?.id === block.id ? { ...current, lessons: current.lessons.map((item) =>
                item.id === result.materialId ? { ...item, completed: true } : item) } : current);
            });
          }}><Check size={16} aria-hidden /> {completed ? "Урок пройден" : "Отметить пройденным"}</button>
        </div> : null}
      </> : block ? (
        <>
        <p className="text-sm font-medium text-slate-600">Пройдено: {block.lessons.filter((item) => item.completed).length} из {block.lessons.length}</p>
        <ol className="list-decimal space-y-2 pl-6">
          {block.lessons.map(({ id, title, completed }) => <li key={id}><button type="button" className={button} disabled={loading}
            onClick={() => void load<Omit<Lesson, "id">>({ action: "lesson", programId: overview.program.id, trackId: block.id, materialId: id },
              (data) => setLesson({ ...data, id }))}>
            {completed ? <Check size={16} aria-label="Пройден" className="shrink-0 text-emerald-700" /> : null}
            <span className="min-w-0 break-words">{title}</span>
          </button></li>)}
        </ol>
        </>
      ) : <>
        <p className="whitespace-pre-wrap break-words text-sm text-slate-600">{overview.program.description}</p>
        <ProgramBlockList blocks={overview.blocks} onOpen={(trackId) => {
          void load<Omit<Block, "id">>({ action: "open", programId: overview.program.id, trackId }, (data) =>
            setBlock({ ...data, id: trackId }));
        }} />
      </>}
    </> : <>
      <h2 className="text-lg font-semibold">Учебные программы</h2>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((program) => <li className="min-w-0" key={program.id}>
          <button type="button" className="w-full overflow-hidden rounded-lg border border-slate-200 bg-white text-left hover:border-orange-400"
            disabled={loading} onClick={() => void load<Overview>({ action: "overview", programId: program.id }, setOverview)}>
            {program.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={program.coverUrl} alt="" loading="lazy" className="aspect-video w-full object-cover" />
            ) : null}
            <span className="block break-words px-4 pt-4 font-semibold">{program.title}</span>
            <span className="block break-words px-4 pb-4 pt-1 text-sm text-slate-600">{program.description}</span>
          </button>
        </li>)}
      </ul>
    </>}
    {loading ? <p role="status" className="text-sm text-slate-500">Загружаем…</p> : null}
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
  </section>;
}

"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CheckCircle2, ExternalLink, FileText, LoaderCircle, X } from "lucide-react";
import { ProgramBlockList } from "@/components/ProgramBlockList";
import { AdaptiveVideo } from "@/components/AdaptiveVideo";
import { TrackLessonList } from "@/components/TrackLessonList";
import { VideoPoster } from "@/components/VideoPoster";
import { coverImageSrc } from "@/lib/cover-image";
import { getFilePreviewUrl } from "@/lib/file-preview";
import type { ProgramBlockContent, ProgramLessonRow, programBlockTeaser } from "@/lib/program-blocks";
import type { ProgramSummary } from "@/lib/use-program-catalog";
import { videoRequest } from "@/lib/video-client";
import { getYouTubeEmbedUrl, withEmbedAutoplay } from "@/lib/youtube";

type Overview = { program: ProgramSummary; blocks: ReturnType<typeof programBlockTeaser>[] };
type Block = ProgramBlockContent & { id: string };
type Lesson = { id: string; title: string; description: string; source: "private-video" | "link"; type: "video" | "file"; url: string; adaptiveUrl?: string; coverUrl?: string; expiresAtMs: number | null };
const button = "inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-left text-sm font-medium text-slate-800 hover:bg-orange-50";
const programStateLabels = { draft: "Черновик", published: "Опубликована", archived: "Архив" };

function BlockDialog({ title, description, footer, children, onBack, onClose }: {
  title: string; description?: string; footer?: ReactNode; children: ReactNode; onBack?: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const titleId = useId();
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.overflow;
    dialog.current?.showModal();
    root.style.overflow = "hidden";
    return () => { root.style.overflow = previous; };
  }, []);
  const viewingLesson = Boolean(onBack);
  useEffect(() => { if (body.current) body.current.scrollTop = viewingLesson ? 0 : listScroll.current; }, [viewingLesson]);
  return createPortal(<dialog ref={dialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }}
    className="fixed inset-0 m-auto h-[100dvh] max-h-none w-full max-w-4xl overflow-hidden bg-white p-0 text-slate-950 shadow-2xl backdrop:bg-slate-950/50 sm:h-[min(92dvh,54rem)] sm:w-[calc(100%-2rem)] sm:rounded-lg">
    <div className="flex h-full max-h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b border-slate-100 p-4 sm:p-5">
        {onBack ? <button type="button" aria-label="К урокам" title="К урокам" className={button} onClick={onBack}>
          <ArrowLeft size={18} aria-hidden />
        </button> : null}
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="break-words text-xl font-semibold leading-tight">{title}</h2>
          {description ? <p className="mt-2 max-h-[24dvh] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6 text-slate-600">{description}</p> : null}
        </div>
        <button type="button" aria-label="К блокам" title="К блокам" onClick={onClose}
          className="shrink-0 rounded-md p-2 text-slate-600 hover:bg-slate-100">
          <X size={20} aria-hidden />
        </button>
      </header>
      <div ref={body} onScroll={(event) => { if (!viewingLesson) listScroll.current = event.currentTarget.scrollTop; }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-5">{children}</div>
      {footer ? <footer className="shrink-0 border-t border-slate-100 p-4 sm:p-5">{footer}</footer> : null}
    </div>
  </dialog>, document.body);
}

export function ProgramCatalog({ programs: items, status, retry, adminPreview = false }: {
  programs: ProgramSummary[]; status: "loading" | "ready" | "error"; retry: () => void; adminPreview?: boolean;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [openedProgram, setOpenedProgram] = useState<ProgramSummary | null>(null);
  const [block, setBlock] = useState<Block | null>(null);
  const [openedBlock, setOpenedBlock] = useState<Overview["blocks"][number] | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [selectedLesson, setSelectedLesson] = useState<ProgramLessonRow | null>(null);
  const [completion, setCompletion] = useState<Record<string, "pending" | "confirmed" | "failed">>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const writes = useRef(new Set<string>());

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!lesson?.expiresAtMs) return;
    let timer: number;
    const check = () => {
      const wait = lesson.expiresAtMs! - Date.now();
      if (wait > 0) timer = window.setTimeout(check, Math.min(wait, 2_147_483_647));
      else {
        setLesson(null);
        setSelectedLesson(null);
        setOpenedBlock(null);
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
      const result = await videoRequest<T>("/v1/programs", { ...payload, adminPreview }, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (!controller.signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось открыть программу.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function clearLesson() {
    request.current?.abort();
    setLoading(false);
    setError("");
    setLesson(null);
    setSelectedLesson(null);
  }

  function openProgram(program: ProgramSummary) {
    setOpenedProgram(program);
    void load<Overview>({ action: "overview", programId: program.id }, setOverview);
  }

  function openBlock(trackId: string) {
    const teaser = overview?.blocks.find((item) => item.trackId === trackId && item.available);
    if (!overview || !teaser) return;
    setOpenedBlock(teaser);
    void load<ProgramBlockContent>({ action: "open", programId: overview.program.id, trackId }, (data) =>
      setBlock({ ...data, id: trackId }));
  }

  function closeBlock() {
    clearLesson();
    setOpenedBlock(null);
    setBlock(null);
  }

  function openLesson(row: ProgramLessonRow) {
    if (!overview || !block) return;
    setSelectedLesson(row);
    setLesson(null);
    void load<Omit<Lesson, "id">>({ action: "lesson", programId: overview.program.id, trackId: block.id, materialId: row.id },
      (data) => setLesson({ ...data, id: row.id }));
  }

  function progressKey(id: string) { return JSON.stringify([overview?.program.id, block?.id, id]); }

  async function completeLesson() {
    if (adminPreview || !lesson || !overview || !block) return;
    const key = progressKey(lesson.id);
    if (writes.current.has(key)) return;
    writes.current.add(key);
    setCompletion((state) => ({ ...state, [key]: "pending" }));
    try {
      const result = await videoRequest<{ materialId: string; completed: boolean }>("/v1/programs", {
        action: "complete", programId: overview.program.id, trackId: block.id, materialId: lesson.id,
      }, AbortSignal.timeout(15000));
      if (result.completed !== true || result.materialId !== lesson.id) throw new Error("Progress not confirmed");
      setCompletion((state) => ({ ...state, [key]: "confirmed" }));
    } catch {
      setCompletion((state) => ({ ...state, [key]: "failed" }));
    } finally {
      writes.current.delete(key);
    }
  }

  if (status !== "ready") return <section className="space-y-3" aria-label="Учебные программы">
    <h2 className="text-lg font-semibold">Учебные программы</h2>
    {status === "loading" ? <div role="status" className="flex min-h-36 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-sm text-slate-600">
      <LoaderCircle size={16} className="animate-spin text-orange-600" aria-hidden /> Загружаем учебные программы…
    </div> : <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
      <p role="alert" className="text-sm text-red-700">Не удалось загрузить учебные программы.</p>
      <button type="button" className={button} onClick={retry}>Повторить</button>
    </div>}
  </section>;
  if (!items.length) return null;
  const videoHost = lesson?.type === "video" && lesson.source === "link" ? new URL(lesson.url).hostname : "";
  const embed = lesson && ["youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com", "player.vimeo.com"].includes(videoHost)
    ? getYouTubeEmbedUrl(lesson.url) : null;
  const cover = coverImageSrc(lesson?.coverUrl);
  const filePreview = lesson?.type === "file" ? getFilePreviewUrl(lesson.url) : undefined;
  const completed = new Set(block?.lessons.filter((item) => item.completed || completion[progressKey(item.id)] === "confirmed").map(({ id }) => id));
  const pending = new Set(block?.lessons.filter((item) => !completed.has(item.id) && completion[progressKey(item.id)] === "pending").map(({ id }) => id));
  const lessonCompleted = Boolean(lesson && completed.has(lesson.id));
  const lessonPending = Boolean(lesson && pending.has(lesson.id));
  const lessonFailed = Boolean(lesson && !lessonCompleted && completion[progressKey(lesson.id)] === "failed");
  return <section className="space-y-4 border-b border-slate-200 pb-5" aria-label="Учебные программы">
    {openedProgram ? <>
      <button type="button" className={button} onClick={() => {
        closeBlock();
        setOpenedProgram(null);
        setOverview(null);
      }}><ArrowLeft size={16} aria-hidden />Все программы</button>
      <h2 className="break-words text-lg font-semibold">{overview?.program.title ?? openedProgram.title}</h2>
      <p className="whitespace-pre-wrap break-words text-sm text-slate-600">{overview?.program.description ?? openedProgram.description}</p>
      {overview ? <ProgramBlockList blocks={overview.blocks} onOpen={openBlock} /> : null}
      {!overview && error ? <button type="button" className={button} onClick={() => openProgram(openedProgram)}>Повторить</button> : null}
      {openedBlock ? <BlockDialog title={selectedLesson?.title ?? block?.title ?? openedBlock.title}
        description={lesson?.description ?? selectedLesson?.description ?? block?.description ?? openedBlock.description}
        onClose={closeBlock} onBack={selectedLesson ? clearLesson : undefined}
        footer={adminPreview ? <span className="text-sm text-slate-600">Предпросмотр администратора</span> : selectedLesson ? lesson && <>
          <button type="button"
            className={`inline-flex min-h-10 items-center gap-2 rounded-md px-3 py-2 text-sm font-semibold ${
              lessonCompleted ? "bg-emerald-50 text-emerald-800" : "border border-slate-200 text-slate-800 hover:bg-orange-50"
            }`} disabled={lessonPending || lessonCompleted} onClick={() => void completeLesson()}>
            {lessonPending ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <CheckCircle2 size={16} aria-hidden />}
            {lessonCompleted ? "Материал изучен" : lessonPending ? "Сохраняем…" : "Завершить изучение"}
          </button>
          {lessonFailed ? <p role="alert" className="mt-2 text-sm text-red-700">Не удалось подтвердить сохранение. Повторите попытку.</p> : null}
        </> : block && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-medium text-slate-700">
          <span>Завершено материалов: {completed.size} из {block.lessons.length}</span>
          <progress aria-label="Прогресс блока" value={completed.size} max={block.lessons.length || 1}
            className="h-2 w-full max-w-48 accent-orange-600" />
        </div>}>
        {lesson ? <>
        {lesson.type === "video" ? <div className="aspect-video overflow-hidden rounded-lg bg-black">
          <VideoPoster key={JSON.stringify([lesson.id, lesson.url, cover])} title={lesson.title} coverUrl={cover}>
            {(started) => lesson.source === "private-video"
              ? <AdaptiveVideo url={lesson.url} adaptiveUrl={lesson.adaptiveUrl} poster={cover} title={lesson.title} autoPlay={started} />
              : embed ? <iframe src={started ? withEmbedAutoplay(embed) : embed} className="h-full w-full"
                  title={lesson.title} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />
              : <div className="flex h-full items-center justify-center"><a className={button} href={lesson.url}
                  target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden /> Открыть видео</a></div>}
          </VideoPoster>
        </div> : <div className="flex h-full min-h-0 flex-col items-start gap-3">
          <a className={button} href={lesson.url} target="_blank" rel="noreferrer"><FileText size={16} aria-hidden /> Открыть в новой вкладке</a>
          {filePreview ? <iframe src={filePreview} title={`Предпросмотр: ${lesson.title}`} referrerPolicy="no-referrer"
            className="min-h-[clamp(10rem,36dvh,16rem)] w-full flex-1 rounded-lg border border-slate-200 bg-slate-50" allowFullScreen /> : null}
        </div>}
        </> : selectedLesson ? <>
          {loading ? <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle size={16} className="animate-spin" aria-hidden /> Загружаем материал…</p> : null}
          {error ? <><p role="alert" className="text-sm text-red-700">{error}</p>
            <button type="button" className={button} onClick={() => openLesson(selectedLesson)}>Повторить</button></> : null}
        </> : !block ? <>
          {loading ? <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle size={16} className="animate-spin" aria-hidden /> Загружаем уроки…</p> : null}
          {error ? <><p role="alert" className="text-sm text-red-700">{error}</p>
            <button type="button" className={button} onClick={() => openBlock(openedBlock.trackId)}>Повторить</button></> : null}
        </> : block.lessons.length || block.infoBlocks?.length ?
          <TrackLessonList materials={block.lessons} infoBlocks={block.infoBlocks} completed={completed} pending={pending} onOpen={openLesson} /> :
          <p className="text-sm text-slate-600">В блоке пока нет материалов.</p>}
      </BlockDialog> : null}
    </> : <>
      <h2 className="text-lg font-semibold">Учебные программы</h2>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((program, index) => <li className="min-w-0" key={program.id}>
          <button type="button" className="w-full overflow-hidden rounded-lg border border-slate-200 bg-white text-left hover:border-orange-400"
            onClick={() => openProgram(program)}>
            {program.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={program.coverUrl} alt="" loading={index === 0 ? "eager" : "lazy"}
                fetchPriority={index === 0 ? "high" : undefined} className="aspect-video w-full object-cover" />
            ) : null}
            <span className="block break-words px-4 pt-4 font-semibold">{program.title}</span>
            {adminPreview && program.state ? <span className="mx-4 mt-2 inline-block rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700">
              {programStateLabels[program.state]}
            </span> : null}
            <span className="block break-words px-4 pb-4 pt-1 text-sm text-slate-600">{program.description}</span>
          </button>
        </li>)}
      </ul>
    </>}
    {loading && !openedBlock ? <p role="status" className="text-sm text-slate-500">Загружаем программу…</p> : null}
    {error && !openedBlock ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
  </section>;
}

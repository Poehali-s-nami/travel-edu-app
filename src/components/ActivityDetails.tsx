"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, CircleCheck } from "lucide-react";
import type { ActivityFilters, ActivityLesson, ActivityMetric, ActivityPage, ActivityPerson } from "@/lib/activity-report";
import { videoRequest } from "@/lib/video-client";

const number = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Qyzylorda", dateStyle: "medium", timeStyle: "short" });

function completionLabel(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? `Завершён: ${date.format(timestamp)}` : "Завершён";
}

function useActivityPage<T>({ from, to, trackId }: ActivityFilters, metric: ActivityMetric, userId?: string) {
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; data: ActivityPage<T> | null } | null>(null);
  const key = `${page}:${attempt}`;
  const result = state?.key === key ? state : null;
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    let current = true;
    videoRequest<ActivityPage<T>>("/admin/activity", { from, to, trackId, metric, userId, page }, controller.signal)
      .then((data) => { if (current) setState({ key, data }); })
      .catch(() => { if (current) setState({ key, data: null }); })
      .finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [from, to, trackId, metric, userId, page, key]);
  return { result, page, setPage, retry: () => setAttempt((n) => n + 1) };
}

function Pagination({ page, setPage, hasMore }: { page: number; setPage: (page: number) => void; hasMore: boolean }) {
  if (!page && !hasMore) return null;
  const style = "flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 hover:bg-slate-50 disabled:opacity-40";
  return <div className="flex items-center justify-end gap-3 pt-3 text-sm">
    <button type="button" className={style} aria-label="Предыдущая страница" title="Предыдущая страница"
      disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
    <span>Страница {page + 1}</span>
    <button type="button" className={style} aria-label="Следующая страница" title="Следующая страница"
      disabled={!hasMore} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
  </div>;
}

function ReportStatus({ loading, retry }: { loading: boolean; retry: () => void }) {
  return <p role="status" className="py-3 text-sm text-slate-600">
    {loading ? "Загружаем данные…" : <>Не удалось загрузить данные. <button type="button" onClick={retry}
      className="font-semibold text-orange-700 underline">Повторить</button></>}
  </p>;
}

function PersonLessons({ filters, metric, id }: { filters: ActivityFilters; metric: ActivityMetric; id: string }) {
  const { result, page, setPage, retry } = useActivityPage<ActivityLesson>(filters, metric, id);
  if (!result?.data) return <div className="px-3"><ReportStatus loading={!result} retry={retry} /></div>;
  return <div className="border-t border-slate-200 bg-white px-3 pb-3">
    {result.data.rows.length ? <ul className="divide-y divide-slate-100">
      {result.data.rows.map((lesson) => <li key={lesson.id} className="grid gap-1 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3">
        <span className="min-w-0 break-words font-medium text-slate-900">{lesson.title}</span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 sm:justify-end">
          {lesson.views > 0 ? <span>Просмотры: {number.format(lesson.views)}</span> : null}
          {lesson.completedAt ? <span className="inline-flex items-center gap-1 text-emerald-800">
            <CircleCheck size={14} aria-hidden="true" /> {completionLabel(lesson.completedAt)}
          </span> : null}
        </span>
      </li>)}
    </ul> : <p className="py-3 text-sm text-slate-600">Нет уроков за выбранный период.</p>}
    <Pagination page={page} setPage={setPage} hasMore={result.data.hasMore} />
  </div>;
}

export function ActivityDetails({ filters, metric, title }: { filters: ActivityFilters; metric: ActivityMetric; title: string }) {
  const { result, page, setPage, retry } = useActivityPage<ActivityPerson>(filters, metric);
  const [expanded, setExpanded] = useState<string | null>(null);
  return <section id="activity-details" className="border-t border-slate-200 pt-4" aria-labelledby="details-title">
    <h3 id="details-title" className="mb-3 text-base font-semibold text-slate-950">{title}: по пользователям</h3>
    {!result?.data ? <ReportStatus loading={!result} retry={retry} /> : <>
      {result.data.rows.length ? <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200">
        {result.data.rows.map((person) => <li key={person.id}>
          <button type="button" aria-expanded={expanded === person.id}
            className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 bg-slate-50 px-3 py-2.5 text-left text-sm hover:bg-orange-50 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
            onClick={() => setExpanded((current) => current === person.id ? null : person.id)}>
            <span className="break-words font-semibold text-slate-900">{person.name}</span>
            <span className="col-start-1 row-start-2 flex flex-wrap gap-x-3 text-xs text-slate-600 sm:col-start-2 sm:row-start-1">
              <span>Просмотры: {number.format(person.views)}</span><span>Завершено: {number.format(person.completed)}</span>
            </span>
            <ChevronDown className={`col-start-2 row-start-1 shrink-0 text-slate-500 sm:col-start-3 ${expanded === person.id ? "rotate-180" : ""}`}
              size={16} aria-hidden="true" />
          </button>
          {expanded === person.id ? <PersonLessons filters={filters} id={person.id} metric={metric} /> : null}
        </li>)}
      </ul> : <p className="py-3 text-sm text-slate-600">Нет пользователей за выбранный период.</p>}
      <Pagination page={page} setPage={(next) => { setExpanded(null); setPage(next); }} hasMore={result.data.hasMore} />
    </>}
  </section>;
}

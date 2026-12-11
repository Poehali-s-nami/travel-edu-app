"use client";

import { useEffect, useMemo, useState } from "react";
import { CircleCheck, Eye, Users } from "lucide-react";
import { activityDay, activityRange, shiftActivityDay } from "@/lib/activity-dates";
import { videoRequest } from "@/lib/video-client";
import type { LearningTrack } from "@/types/material";

type Totals = { active: number; views: number; completed: number };
type Report = { key: string; totals: Totals } | { key: string; failed: true };
const format = new Intl.NumberFormat("ru-RU");
const field = "mt-1 block min-w-0 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900";
const metrics = [
  { key: "active", title: "Активные пользователи", detail: "Открыли материал или завершили урок", Icon: Users },
  { key: "views", title: "Просмотры", detail: "Одно открытие материала на пользователя в день", Icon: Eye },
  { key: "completed", title: "Завершённые уроки", detail: "Материалы, отмеченные изученными", Icon: CircleCheck }
] as const;

export function ActivityWorkspace({ tracks }: { tracks: LearningTrack[] }) {
  const today = activityDay();
  const [from, setFrom] = useState(() => shiftActivityDay(today, -29));
  const [to, setTo] = useState(today);
  const [trackId, setTrackId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const valid = Boolean(activityRange(from, to));
  const key = JSON.stringify([from, to, trackId, attempt]);
  const result = report?.key === key ? report : null;
  const totals = result && "totals" in result ? result.totals : null;
  const options = useMemo(() => [...tracks].sort((a, b) => a.title.localeCompare(b.title, "ru")), [tracks]);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    let current = true;
    videoRequest<Totals>("/admin/activity", { from, to, trackId }, controller.signal)
      .then((totals) => { if (current) setReport({ key, totals }); })
      .catch(() => { if (current) setReport({ key, failed: true }); })
      .finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [from, to, trackId, valid, key]);

  return (
    <section className="space-y-5" aria-labelledby="activity-title">
      <h2 id="activity-title" className="text-lg font-bold text-slate-950">Статистика активности</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[10rem_10rem_minmax(0,1fr)]">
        <label className="min-w-0 text-sm font-medium text-slate-700">С даты
          <input className={field} type="date" value={from} max={today} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="min-w-0 text-sm font-medium text-slate-700">По дату включительно
          <input className={field} type="date" value={to} max={today} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label className="min-w-0 text-sm font-medium text-slate-700">Обучающий трек
          <select className={field} value={trackId} onChange={(event) => setTrackId(event.target.value)}>
            <option value="">Все треки</option>
            {options.map((track) => <option key={track.id} value={track.id}>{track.title}</option>)}
          </select>
        </label>
      </div>
      <div className="min-h-8 text-sm text-slate-600" aria-live="polite">
        {!valid ? "Выберите обе даты. Период должен быть не длиннее 366 дней и не включать будущие даты."
          : !result ? "Загружаем статистику…"
          : "failed" in result ? <span>Не удалось загрузить статистику. <button type="button" className="font-semibold text-orange-700 underline" onClick={() => setAttempt((n) => n + 1)}>Повторить</button></span>
          : "Даты по времени Казахстана (UTC+5)."}
      </div>
      <dl className="grid gap-3 sm:grid-cols-3" aria-busy={valid && !result}>
        {metrics.map(({ key, title, detail, Icon }) => (
          <div key={key} className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-white p-4">
            <dt className="flex items-start gap-2 text-sm font-semibold text-slate-900"><Icon className="shrink-0 text-orange-600" size={17} aria-hidden="true" />{title}</dt>
            <dd className="text-2xl font-bold tabular-nums text-slate-950">{totals ? format.format(totals[key]) : "–"}</dd>
            <dd className="text-xs leading-5 text-slate-600">{detail}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-slate-600">Просмотры учитываются с момента запуска статистики. Ранее сохранённые завершения включены.</p>
    </section>
  );
}

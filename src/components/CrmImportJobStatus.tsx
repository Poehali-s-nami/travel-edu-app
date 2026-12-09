"use client";

import { useEffect, useRef, useState } from "react";
import type { ImportUser } from "@/lib/crm-import-engine";
import { videoRequest } from "@/lib/video-client";

type Job = { id: string; status: "queued" | "running" | "paused" | "completed" | "expired"; processed: number; total: number;
  updatedAt: number; result: { imported?: number; created?: number; updated?: number; conflicts?: number; skipped?: number;
    syncWarnings?: number; archiveSkipped?: number; archivedWithoutLogin?: number } };

export function useCrmImportJob(adminId: string | null, visible: boolean) {
  const [status, setStatus] = useState<{ actor: string; job: Job | null } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<{ admin: string; file: string; id: string } | null>(null);
  const revision = useRef(0);
  const job = status?.actor === adminId ? status?.job ?? null : null;

  useEffect(() => {
    if (!adminId || !visible) return;
    const controller = new AbortController();
    const update = async () => {
      const before = revision.current;
      try {
        const result = await videoRequest<{ job: Job | null }>("/admin/crm-import-jobs", { action: "status" }, controller.signal);
        if (!controller.signal.aborted && revision.current === before) setStatus({ actor: adminId, job: result.job });
      } catch {
        // A failed poll does not cancel the server job.
      }
    };
    void update();
    const timer = window.setInterval(update, 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [adminId, visible]);

  async function send(input: object) {
    if (!adminId) return false;
    setBusy(true);
    setMessage("");
    ++revision.current;
    try {
      const result = await videoRequest<{ job: Job | null; deliveryDelayed?: boolean }>("/admin/crm-import-jobs", input, AbortSignal.timeout(20000));
      ++revision.current;
      setStatus({ actor: adminId, job: result.job });
      if (result.deliveryDelayed) setMessage("Задание сохранено, но очередь пока недоступна. Повторите запуск в этой карточке.");
      return Boolean(result.job);
    } catch (error) {
      setMessage(error instanceof Error && error.name !== "TimeoutError" ? error.message : "Не удалось подтвердить постановку в очередь. Проверьте статус и повторите действие.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { job, message, busy, active: Boolean(job && ["queued", "running", "paused"].includes(job.status)),
    async start(file: string, users: ImportUser[], temporaryPassword: string, options: {
      archiveMissing: boolean; fullExportConfirmed: boolean; blockedCrmIdsWithoutLogin: string[];
    }) {
      if (!adminId) return false;
      if (!request.current || request.current.admin !== adminId || request.current.file !== file ||
          (job?.id === request.current.id && (job.status === "completed" || job.status === "expired"))) {
        request.current = { admin: adminId, file, id: crypto.randomUUID() };
      }
      return send({ action: "start", id: request.current.id, users, temporaryPassword, ...options });
    },
    resume: () => job && send({ action: "resume", id: job.id }),
  };
}

export function CrmImportJobStatus({ state }: { state: ReturnType<typeof useCrmImportJob> }) {
  const { job, message, busy, resume } = state;
  if (!job && !message) return null;
  const stale = job?.status === "running" && Date.now() - job.updatedAt > 16 * 60_000;
  const labels = { queued: "В очереди", running: "Выполняется", paused: "Приостановлен", completed: "Завершён", expired: "Задание недоступно" };
  return <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-4" aria-label="Фоновый CRM-импорт">
    {job ? <>
      <h3 className="font-semibold text-slate-900">Фоновый CRM-импорт: {labels[job.status]}</h3>
      <p role="status" className="text-sm text-slate-600">Проверено записей: {job.processed} из {job.total}.</p>
      <progress className="block h-2 w-full max-w-md accent-orange-600" value={job.processed} max={job.total} aria-label="Обработано записей" />
      {job.status === "completed" ? <p className="text-sm text-slate-600">
        Создано: {job.result.created ?? 0}. Обновлено: {job.result.updated ?? 0}. Пропущено: {job.result.skipped ?? 0}.
        {job.result.conflicts ? ` Конфликтов: ${job.result.conflicts}.` : ""}
        {job.result.archivedWithoutLogin ? ` Заблокировано по CRM ID: ${job.result.archivedWithoutLogin}.` : ""}
        {job.result.archiveSkipped ? " Архивация отсутствующих пропущена: проверьте конфликты и полноту выгрузки." : ""}
        {job.result.syncWarnings ? " Некоторые офисные группы не синхронизированы с каталогом." : ""}
      </p> : null}
      {job.status === "queued" || job.status === "paused" || stale ? <button type="button" disabled={busy} onClick={() => void resume()}
        className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">Продолжить импорт</button> : null}
    </> : null}
    {message ? <p role="alert" className="text-sm text-red-700">{message}</p> : null}
  </section>;
}

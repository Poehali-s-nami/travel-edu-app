"use client";

import { useState } from "react";
import { Check, Import } from "lucide-react";
import type { User } from "firebase/auth";
import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp, type Firestore } from "firebase/firestore";
import { syncD1Documents } from "@/lib/d1-admin-sync";
import { videoRequest } from "@/lib/video-client";
import { ADMIN_ONLY, isAdminOnly, parsePrivateTrackImport, planPrivateTrackImport, type ImportRow } from "@/lib/private-track-import";
import type { LearningTrack } from "@/types/material";

type Plan = ReturnType<typeof planPrivateTrackImport>;

export async function readPlan(db: Firestore, track: LearningTrack, rows: ImportRow[]) {
  const metadata = await getDocFromServer(doc(db, "catalogMeta", "current"));
  const [snapshot, catalog] = await Promise.all([
    getDocFromServer(doc(db, "tracks", track.id)),
    getDocsFromServer(collection(db, "materials")),
  ]);
  const current = snapshot.data();
  if (!current || current.title !== track.title) throw new Error("Трек изменился. Выберите его заново.");
  const plan = planPrivateTrackImport(current, catalog.docs.map((item) => ({
    ...item.data(), id: item.id
  })), rows);
  const references = rows.flatMap((row) => row.kind === "video" ? [row.reference] : []);
  if (references.length) {
    const result = await videoRequest<{ verified: number }>("/admin/video-verify-objects", { references }, AbortSignal.timeout(65_000));
    if (result.verified !== references.length) throw new Error("Проверены не все видео. Запись отменена.");
  }
  return { plan, revision: metadata.data()?.revision as unknown, materialIds: current.materialIds as unknown };
}

export async function savePlan(db: Firestore, track: LearningTrack, preview: Plan) {
  const rows = preview.map(({ row }) => row);
  const fresh = await readPlan(db, track, rows);
  const actions = (plan: Plan) => plan.map((item) => item.action).join(",");
  if (actions(fresh.plan) !== actions(preview)) throw new Error("Каталог изменился. Проверьте пакет заново.");
  await runTransaction(db, async (transaction) => {
    const trackRef = doc(db, "tracks", track.id);
    const metadataRef = doc(db, "catalogMeta", "current");
    const refs = rows.map((row) => doc(db, "materials", row.id));
    const snapshot = await transaction.get(trackRef);
    const metadata = await transaction.get(metadataRef);
    if (metadata.data()?.revision !== fresh.revision) throw new Error("Каталог изменился. Проверьте пакет заново.");
    const current = snapshot.data();
    if (!current || current.title !== track.title) throw new Error("Трек изменился. Запись отменена.");
    const materials = await Promise.all(refs.map((ref) => transaction.get(ref)));
    const plan = planPrivateTrackImport(current, materials.filter((item) => item.exists()).map((item) => ({
      ...item.data(), id: item.id
    })), rows);
    if (actions(plan) !== actions(preview)) throw new Error("Каталог изменился. Проверьте пакет заново.");
    for (const [index, { row, action }] of plan.entries()) {
      if (row.kind !== "video" || action !== "create") continue;
      transaction.set(refs[index], {
        title: row.title, type: "video", tab: "webinars", description: row.description,
        url: row.reference, coverUrl: typeof current.coverUrl === "string" ? current.coverUrl : "",
        duration: row.duration, category: [], tags: [], format: "Видеоурок",
        author: { name: "", company: "" }, views: 0, testUrl: "", trendingStamp: null,
        hiddenFromLibrary: true, archived: false, audience: ADMIN_ONLY, createdAt: serverTimestamp()
      });
    }
    const materialIds = rows.map(({ id }) => id);
    const reordered = JSON.stringify(current.materialIds) !== JSON.stringify(materialIds);
    if (reordered) transaction.update(trackRef, { materialIds });
    if (reordered || plan.some((item) => item.action === "create")) {
      transaction.set(metadataRef, { revision: crypto.randomUUID(), updatedAt: serverTimestamp() });
    }
  });
}

export function PrivateTrackImport({ db, user, tracks, onBack }: {
  db: Firestore;
  user: User;
  tracks: LearningTrack[];
  onBack: () => void;
}) {
  const drafts = tracks.filter(isAdminOnly);
  const [trackId, setTrackId] = useState("");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Plan | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [needsSync, setNeedsSync] = useState(false);
  const track = drafts.find((item) => item.id === trackId);
  const field = "mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900";
  const button = "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-50";
  const reset = () => { setPreview(null); setStatus(""); setDone(false); setNeedsSync(false); };

  async function check() {
    if (!track) return;
    reset();
    setBusy(true);
    try {
      setPreview((await readPlan(db, track, parsePrivateTrackImport(text, track.id))).plan);
    } catch (error) {
      setStatus(error instanceof SyntaxError ? "Проверьте формат JSON." : error instanceof Error ? error.message : "Не удалось проверить пакет.");
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!track || !preview) return;
    setBusy(true);
    setStatus("");
    let saved = needsSync;
    try {
      if (!saved) {
        await savePlan(db, track, preview);
        saved = true;
      } else {
        const fresh = await readPlan(db, track, preview.map(({ row }) => row));
        if (fresh.plan.some((item) => item.action !== "reuse")
          || JSON.stringify(fresh.materialIds) !== JSON.stringify(preview.map(({ row }) => row.id))) {
          setPreview(null);
          saved = false;
          throw new Error("Трек изменился. Проверьте пакет заново.");
        }
      }
      const documents = [
        ...preview.map(({ row }) => ({ collection: "materials" as const, id: row.id })),
        { collection: "tracks" as const, id: track.id }
      ];
      const sync = await syncD1Documents(user, documents, AbortSignal.timeout(65_000));
      if (sync.synced !== documents.length) throw new Error("Каталог подтвердил не все материалы.");
      setStatus(`Готово. Материалов в треке: ${preview.length}. Доступ ученикам не открыт.`);
      setNeedsSync(false);
      setDone(true);
    } catch (error) {
      setNeedsSync(saved);
      if (!saved) setPreview(null);
      setStatus(saved
        ? "Карточки сохранены. Каталог пока не подтвердил обновление. Повторите синхронизацию."
        : error instanceof Error ? error.message : "Не удалось сохранить пакет.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold text-slate-950">Импорт материалов в скрытый трек</h3>
        <button type="button" disabled={busy} className={`${button} border border-slate-200`} onClick={onBack}>Назад</button>
      </div>
      <label className="block text-sm font-medium text-slate-700">Скрытый трек
        <select className={field} value={trackId} disabled={busy} onChange={(event) => { setTrackId(event.target.value); reset(); }}>
          <option value="">{drafts.length ? "Выберите трек" : "Нет скрытых треков"}</option>
          {drafts.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      <label className="block text-sm font-medium text-slate-700">Пакет материалов (JSON)
        <textarea className={field} value={text} rows={6} maxLength={100_000} disabled={busy}
          spellCheck={false} onChange={(event) => { setText(event.target.value); reset(); }} />
      </label>
      {preview && <ol className="max-h-64 list-decimal space-y-2 overflow-auto rounded-lg border border-slate-200 py-3 pl-10 pr-4 text-sm">
        {preview.map(({ row, action }) => <li key={row.id} className="break-words">
          {row.title}<span className="ml-2 text-slate-600">{action === "reuse" ? "Уже есть" : "Новая карточка"}</span>
        </li>)}
      </ol>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`${button} border border-slate-200`} disabled={!track || !text.trim() || busy} onClick={() => void check()}>
          <Check size={17} /> Проверить пакет
        </button>
        {preview && !done && <button type="button" className={`${button} bg-[#ea6a00] text-white`} disabled={busy} onClick={() => void submit()}>
          <Import size={17} /> {needsSync ? "Повторить синхронизацию" : "Добавить в скрытый трек"}
        </button>}
      </div>
      <p role="status" className="text-sm text-slate-700">{busy ? "Проверяем данные…" : status}</p>
    </section>
  );
}

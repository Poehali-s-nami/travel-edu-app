"use client";

import { useEffect, useState } from "react";
import { collection, doc, getDocFromServer, onSnapshot, setDoc, type Firestore } from "firebase/firestore";
import { BlockAudience, ProgramBlocksEditor } from "@/components/ProgramBlocksEditor";
import { ProgramBlockGrants } from "@/components/ProgramBlockGrants";
import { AdminListSearch, matchesAdminSearch } from "@/components/AdminListSearch";
import { CoverField } from "@/components/CoverField";
import { useEditorDraft, useEditorNavigation } from "@/components/UnsavedEditor";
import type { LearningProgram, ProgramBlockGrant } from "@/lib/program-blocks";
import type { AccessUser } from "@/types/access-user";
import type { LearningTrack, Material } from "@/types/material";
import type { TrainingGroup } from "@/types/training-group";

const emptyProgram: LearningProgram = {
  id: "", title: "", description: "", coverUrl: "", published: false, blocks: [],
  audience: { mode: "restricted", roles: [], groupIds: [] },
};
const input = "w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm";
const save = "rounded-md bg-orange-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";

export function ProgramsWorkspace({ db, tracks, groups, users, materials }: {
  db: Firestore;
  tracks: LearningTrack[];
  groups: TrainingGroup[];
  users: AccessUser[];
  materials: Material[];
}) {
  const [programs, setPrograms] = useState<LearningProgram[]>([]);
  const [draft, setDraft] = useState(emptyProgram);
  const [saved, setSaved] = useState(emptyProgram);
  const [busy, setBusy] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [person, setPerson] = useState("");
  const [search, setSearch] = useState("");
  const navigate = useEditorNavigation();
  useEffect(() => onSnapshot(collection(db, "programs"), (snapshot) => {
    setPrograms(snapshot.docs.map((record) => ({ ...record.data(), id: record.id } as LearningProgram)));
  }, () => setMessage("Не удалось загрузить программы.")), [db]);

  const saveProgram = async () => {
    if (coverBusy || busy) return false;
    if (!draft.title.trim() || draft.blocks.length > 12 || (draft.published && (!draft.blocks.length ||
        draft.blocks.some((block) => !tracks.some((track) => track.id === block.trackId && !track.archived))))) {
      setMessage("Укажите название. Для публикации добавьте от 1 до 12 действующих треков.");
      return false;
    }
    setBusy(true);
    try {
      const ref = draft.id ? doc(db, "programs", draft.id) : doc(collection(db, "programs"));
      const { id: _id, ...value } = draft;
      await setDoc(ref, { ...value, title: value.title.trim() });
      const next = { ...value, title: value.title.trim(), id: ref.id };
      setSaved(next);
      setDraft(next);
      setMessage("Программа сохранена.");
      return true;
    } catch {
      setMessage("Не удалось сохранить программу.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const { id: _draftId, ...draftFields } = draft;
  const { id: _savedId, ...savedFields } = saved;
  const saveDraft = useEditorDraft({ ...draftFields, title: draftFields.title.trim() }, saveProgram, () => setDraft(saved),
    undefined, { persistedValue: savedFields, enabled: !person });

  return <section className="space-y-5">
    <label className="block space-y-1 text-sm">Программа
      <select className={input} value={draft.id} disabled={busy || coverBusy} onChange={(event) => {
        const next = programs.find((program) => program.id === event.target.value) ?? emptyProgram;
        navigate(() => { setDraft(next); setSaved(next); setMessage(""); setPerson(""); });
      }}>
        <option value="">Новая программа</option>
        {programs.map((program) => <option key={program.id} value={program.id}>{program.title}</option>)}
      </select>
    </label>
    <fieldset disabled={busy || Boolean(person)} className="space-y-4">
      <label className="block space-y-1 text-sm">Название
        <input className={input} maxLength={150} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">Краткое описание
        <textarea className={input} maxLength={1200} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
      </label>
      <CoverField label="Обложка программы" value={draft.coverUrl} onBusy={setCoverBusy}
        onChange={(coverUrl) => setDraft((current) => ({ ...current, coverUrl }))} />
      <BlockAudience title="Программа" audience={draft.audience} groups={groups}
        onChange={(audience) => setDraft({ ...draft, audience })} />
      <ProgramBlocksEditor blocks={draft.blocks} tracks={tracks} groups={groups} materials={materials}
        onChange={(blocks) => setDraft({ ...draft, blocks })} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.published}
        onChange={(e) => setDraft({ ...draft, published: e.target.checked })} /> Опубликована</label>
      {draft.published ? <p className="text-sm text-slate-600">Для внешних учеников уроки программы будут доступны только внутри её блоков, даже если ранее они были открыты в библиотеке.</p> : null}
      <button type="button" className={save} disabled={busy || coverBusy} onClick={() => void saveDraft()}>Сохранить программу</button>
      <p role="status" className="text-sm text-slate-600">{message}</p>
    </fieldset>
    {saved.id ? <section className="space-y-3 border-t border-slate-200 pt-4">
      <h3 className="font-semibold">Сроки доступа по блокам</h3>
      <AdminListSearch label="Поиск ученика" value={search} onChange={setSearch} />
      <select aria-label="Ученик" className={input} value={person} disabled={busy || coverBusy} onChange={(e) => {
        const next = e.target.value;
        navigate(() => setPerson(next));
      }}>
        <option value="">Выберите ученика</option>
        {users.filter((user) => user.trainingRole === "EXTERNAL" && user.active && !user.archived &&
          (user.id === person || matchesAdminSearch(search, user.displayName, user.login, user.email)))
          .map((user) => <option key={user.id} value={user.id}>{user.displayName} · {user.login}</option>)}
      </select>
      {person ? <GrantEditor key={saved.id + "/" + person} db={db} program={saved} person={person} tracks={tracks} /> : null}
    </section> : null}
  </section>;
}

function GrantEditor({ db, program, person, tracks }: {
  db: Firestore; program: LearningProgram; person: string; tracks: LearningTrack[];
}) {
  const [saved, setSaved] = useState<ProgramBlockGrant[] | null>(null);
  const [grants, setGrants] = useState<ProgramBlockGrant[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let cancelled = false;
    void getDocFromServer(doc(db, "programAccess", person, "programs", program.id)).then((snapshot) => {
      if (cancelled) return;
      const stored = snapshot.data()?.grants;
      const list = Array.isArray(stored) ? stored as ProgramBlockGrant[] : [];
      setSaved(list);
      setGrants(list);
    }, () => { if (!cancelled) setMessage("Не удалось загрузить сроки доступа."); });
    return () => { cancelled = true; };
  }, [db, person, program.id]);

  const saveGrants = async () => {
    if (!saved) return false;
    setBusy(true);
    try {
      const list = grants.filter((grant) => grant.programId === program.id &&
        program.blocks.some((block) => block.trackId === grant.trackId));
      await setDoc(doc(db, "programAccess", person, "programs", program.id), { grants: list });
      setSaved(list);
      setGrants(list);
      setMessage("Сроки доступа сохранены.");
      return true;
    } catch {
      setMessage("Не удалось сохранить сроки доступа.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const persist = useEditorDraft(saved ? grants : [], saveGrants, () => setGrants(saved ?? []), undefined, { persistedValue: saved ?? [] });

  return <fieldset disabled={!saved || busy} className="space-y-3">
    {saved ? <ProgramBlockGrants programId={program.id} blocks={program.blocks} tracks={tracks} grants={grants} onChange={setGrants} /> : null}
    <button type="button" className={save} onClick={() => void persist()}>Сохранить сроки</button>
    <p role="status" className="text-sm text-slate-600">{message}</p>
  </fieldset>;
}

"use client";

import { useId, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { AdminListSearch, matchesAdminSearch } from "@/components/AdminListSearch";
import { AUDIENCE_ROLES } from "@/lib/content-access";
import { addProgramBlock, moveProgramBlock, type ProgramBlock } from "@/lib/program-blocks";
import type { ContentAudience, LearningTrack, Material } from "@/types/material";
import type { TrainingGroup } from "@/types/training-group";

type TrackSummary = Pick<LearningTrack, "id" | "title" | "archived" | "materialIds">;
type LessonSummary = Pick<Material, "id" | "title" | "archived">;
const roleLabels: Record<(typeof AUDIENCE_ROLES)[number], string> = {
  HEAD: "Руководитель", MANAGER: "Менеджер", EMPLOYEE: "Сотрудник", PARTNER: "Партнёр", EXTERNAL: "Внешний",
};
const iconButton = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-35";

export function ProgramBlocksEditor({ blocks, tracks, groups, materials, onChange }: {
  blocks: ProgramBlock[];
  tracks: TrackSummary[];
  groups: TrainingGroup[];
  materials: LessonSummary[];
  onChange: (blocks: ProgramBlock[]) => void;
}) {
  const [candidate, setCandidate] = useState("");
  const candidates = tracks.filter((track) => !track.archived && !blocks.some((block) => block.trackId === track.id));
  const selected = candidates.find((track) => track.id === candidate);
  const chooserId = useId();
  return <section className="min-w-0 space-y-4" aria-label="Редактор блоков">
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 text-sm font-medium text-slate-700" htmlFor={chooserId}>Добавить трек
        <select id={chooserId} value={selected ? candidate : ""} onChange={(event) => setCandidate(event.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">
          <option value="">Выберите трек</option>
          {candidates.map((track) => <option value={track.id} key={track.id}>{track.title}</option>)}
        </select>
      </label>
      <button type="button" disabled={!selected} onClick={() => {
        if (!selected) return;
        onChange(addProgramBlock(blocks, selected.id));
        setCandidate("");
      }} className={iconButton} aria-label="Добавить блок" title="Добавить блок"><Plus size={18} aria-hidden /></button>
    </div>
    {!blocks.length ? <p className="text-sm text-slate-500">Блоков пока нет.</p> : null}
    <ol className="space-y-3">
      {blocks.map((block, index) => {
        const track = tracks.find((track) => track.id === block.trackId);
        const title = track?.title ?? "Трек недоступен";
        const update = (patch: Partial<ProgramBlock>) =>
          onChange(blocks.map((item) => item.trackId === block.trackId ? { ...item, ...patch } : item));
        return <li key={block.trackId} className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 break-words text-sm font-semibold text-slate-950">{index + 1}. {title}</h3>
            <div className="flex shrink-0 gap-1">
              <button type="button" className={iconButton} aria-label={`Поднять: ${title}`} title="Выше"
                disabled={index === 0} onClick={() => onChange(moveProgramBlock(blocks, index, index - 1))}><ArrowUp size={16} aria-hidden /></button>
              <button type="button" className={iconButton} aria-label={`Опустить: ${title}`} title="Ниже"
                disabled={index === blocks.length - 1} onClick={() => onChange(moveProgramBlock(blocks, index, index + 1))}><ArrowDown size={16} aria-hidden /></button>
              <button type="button" className={iconButton} aria-label={`Убрать: ${title}`} title="Убрать из программы"
                onClick={() => onChange(blocks.filter((item) => item.trackId !== block.trackId))}><Trash2 size={16} aria-hidden /></button>
            </div>
          </div>
          <BlockAudience title={title} audience={block.audience} groups={groups} onChange={(audience) => update({ audience })} />
          <label className="mt-3 block text-sm font-medium text-slate-700">Доступ внешних учеников
            <select value={block.accessMode ?? "individual"} onChange={(event) =>
              update({ accessMode: event.target.value === "audience" ? "audience" : "individual" })}
              className="mt-1 block w-full rounded-md border border-slate-200 px-3 py-2 text-sm">
              <option value="individual">Только с персональным сроком блока</option>
              <option value="audience">По группам или ролям, в пределах срока аккаунта</option>
            </select>
          </label>
          {track?.materialIds.length ? <LessonExceptions ids={track.materialIds} materials={materials}
            selected={block.restrictedMaterialIds ?? []} onChange={(restrictedMaterialIds) => update({ restrictedMaterialIds })} /> : null}
        </li>;
      })}
    </ol>
  </section>;
}

function LessonExceptions({ ids, materials, selected, onChange }: {
  ids: string[];
  materials: LessonSummary[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const byId = new Map(materials.map((material) => [material.id, material]));
  const matching = ids.flatMap((id) => {
    const material = byId.get(id);
    return material && !material.archived && matchesAdminSearch(search, material.title) ? [material] : [];
  });
  return <details className="mt-3 text-sm text-slate-700">
    <summary className="cursor-pointer font-medium">Исключения: доступ по карточке материала ({ids.filter((id) => selected.includes(id)).length})</summary>
    <div className="mt-2 space-y-2">
      <AdminListSearch label="Поиск по урокам" value={search} onChange={setSearch} />
      <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-slate-200 p-2">
        {matching.map(({ id, title }) => <label key={id} className="flex items-start gap-2 break-words">
          <input type="checkbox" checked={selected.includes(id)} className="mt-1 accent-orange-600"
            onChange={(event) => onChange(event.target.checked ? [...selected, id] : selected.filter((item) => item !== id))} />
          <span className="min-w-0">{title}</span>
        </label>)}
        {!matching.length ? <p className="text-slate-500">Уроки не найдены.</p> : null}
      </div>
    </div>
  </details>;
}

export function BlockAudience({ title, audience, groups, onChange }: {
  title: string;
  audience: ContentAudience;
  groups: TrainingGroup[];
  onChange: (audience: ContentAudience) => void;
}) {
  const [search, setSearch] = useState("");
  const matching = groups.filter((group) =>
    (!group.archived || audience.groupIds.includes(group.id)) && matchesAdminSearch(search, group.name, group.officeId));
  return <fieldset className="mt-3 space-y-2" aria-label={`Аудитория: ${title}`}>
    <label className="block text-sm font-medium text-slate-700">Доступ к блоку
      <select value={audience.mode} onChange={(event) => {
        const mode = event.target.value as ContentAudience["mode"];
        onChange({ mode, roles: [], groupIds: mode === "everyone" ? [] : audience.groupIds });
      }} className="mt-1 block w-full rounded-md border border-slate-200 px-3 py-2 text-sm">
        <option value="restricted">Выбранным ролям или группам</option>
        <option value="staff_and_groups">Всем сотрудникам + выбранным группам</option>
        <option value="everyone">Всем сотрудникам</option>
      </select>
    </label>
    {audience.mode === "restricted" ? <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {AUDIENCE_ROLES.map((role) => <label key={role} className="flex items-center gap-2">
        <input type="checkbox" checked={audience.roles.includes(role)} className="accent-orange-600"
          onChange={(event) => onChange({ ...audience, roles: event.target.checked
            ? [...audience.roles, role] : audience.roles.filter((item) => item !== role) })} />
        {roleLabels[role]}
      </label>)}
    </div> : null}
    {audience.mode !== "everyone" ? <>
      <AdminListSearch label="Поиск по группам" value={search} onChange={setSearch} />
      <div className="max-h-36 space-y-2 overflow-y-auto rounded-md border border-slate-200 p-2">
        {matching.map((group) => <label key={group.id} className="flex items-start gap-2 break-words text-sm">
          <input type="checkbox" checked={audience.groupIds.includes(group.id)} disabled={group.archived}
            className="mt-1 accent-orange-600" onChange={(event) => onChange({ ...audience, groupIds: event.target.checked
              ? [...audience.groupIds, group.id] : audience.groupIds.filter((id) => id !== group.id) })} />
          <span className="min-w-0">{group.name}{group.archived ? " · архив" : ""}</span>
        </label>)}
        {!matching.length ? <p className="text-sm text-slate-500">Группы не найдены.</p> : null}
      </div>
    </> : null}
  </fieldset>;
}

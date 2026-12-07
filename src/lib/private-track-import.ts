import { MAX_PRIVATE_TRACK_IMPORT, videoObjectKey } from "./video-reference";
export const ADMIN_ONLY = { mode: "restricted", roles: [], groupIds: [] } as const;

export type ImportRow =
  | { id: string; title: string; kind: "existing"; retainExistingAccess?: true }
  | { id: string; title: string; kind: "video"; reference: string; duration: number; description: string };

type CatalogItem = {
  id: string;
  title?: unknown;
  archived?: unknown;
  audience?: unknown;
  url?: unknown;
  type?: unknown;
  hiddenFromLibrary?: unknown;
};

const invalid = (message: string): never => { throw new Error(message); };
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : invalid("Строка пакета должна быть объектом.");

export function isAdminOnly(item: { archived?: unknown; audience?: unknown }) {
  if (item.archived === true || !item.audience || typeof item.audience !== "object") return false;
  const audience = item.audience as Partial<typeof ADMIN_ONLY>;
  return audience.mode === "restricted" && Array.isArray(audience.roles) && !audience.roles.length
    && Array.isArray(audience.groupIds) && !audience.groupIds.length;
}

export function parsePrivateTrackImport(value: string, expectedTrackId: string): ImportRow[] {
  if (value.length > 100_000) invalid("Пакет слишком большой.");
  const { trackId, materials: rows } = record(JSON.parse(value));
  if (!expectedTrackId || trackId !== expectedTrackId) invalid("Пакет подготовлен для другого трека.");
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_PRIVATE_TRACK_IMPORT) {
    return invalid(`В пакете должно быть от 1 до ${MAX_PRIVATE_TRACK_IMPORT} материалов.`);
  }
  const seen = new Set<string>();
  const titles = new Set<string>();
  return rows.map((entry, index) => {
    const { title, materialId, reference, duration, description = "", retainExistingAccess } = record(entry);
    const row = index + 1;
    if (typeof title !== "string" || !title.trim() || title.length > 200) return invalid(`Строка ${row}: проверьте название.`);
    let result: ImportRow;
    if (typeof materialId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(materialId) && reference === undefined) {
      result = { id: materialId, title: title.trim(), kind: "existing",
        ...(retainExistingAccess === true ? { retainExistingAccess: true } : {}) };
    } else {
      const key = videoObjectKey(reference);
      if (!key || typeof reference !== "string" || materialId !== undefined || typeof duration !== "number"
        || !Number.isInteger(duration) || duration < 1 || duration > 1440
        || typeof description !== "string" || description.length > 4000 || retainExistingAccess !== undefined) {
        return invalid(`Строка ${row}: проверьте ссылку на MP4, длительность и описание.`);
      }
      result = {
        id: `video-import-${key.slice("lessons/".length, -".mp4".length)}`, title: title.trim(),
        kind: "video", reference, duration, description: description.trim()
      };
    }
    const normalized = titleKey(result.title);
    if (!normalized || seen.has(result.id) || titles.has(normalized)) invalid(`Строка ${row}: дубликат в пакете.`);
    seen.add(result.id);
    titles.add(normalized);
    return result;
  });
}

function titleKey(title: string) {
  return title.normalize("NFKC").toLocaleLowerCase("ru").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function planPrivateTrackImport(
  track: { archived?: unknown; audience?: unknown; materialIds?: unknown },
  materials: CatalogItem[], rows: ImportRow[]
) {
  if (!isAdminOnly(track)) invalid("Импорт доступен только в трек без назначенных ролей и групп.");
  if (!Array.isArray(track.materialIds) || !track.materialIds.every((id) => rows.some((row) => row.id === id))) {
    return invalid("Пакет должен содержать все текущие материалы трека.");
  }
  const currentIds = new Set(track.materialIds);
  return rows.map((row, index) => {
    const matches = materials.filter((item) => item.id === row.id
      || (typeof item.title === "string" && titleKey(item.title) === titleKey(row.title))
      || (row.kind === "video" && item.url === row.reference));
    if (matches.length > 1) invalid(`Строка ${index + 1}: найден дубликат в каталоге.`);
    const [match] = matches;
    if (match || row.kind === "existing") {
      const retainAttached = row.kind === "existing" && row.retainExistingAccess && currentIds.has(row.id)
        && match?.archived !== true && (match?.type === "file" ||
          (match?.type === "video" && match.hiddenFromLibrary === true && Boolean(videoObjectKey(match.url))));
      if (!match || match.id !== row.id || match.title !== row.title
        || (!retainAttached && (!isAdminOnly(match) || match.hiddenFromLibrary !== true))
        || (row.kind === "video" && (match.url !== row.reference || match.type !== "video"))) {
        invalid(`Строка ${index + 1}: карточка не найдена, совпадает с другой или не скрыта.`);
      }
      return { row, action: "reuse" as const };
    }
    return { row, action: "create" as const };
  });
}

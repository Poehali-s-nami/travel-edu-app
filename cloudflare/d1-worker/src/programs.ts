import { hasCurrentAccess } from "../../../src/lib/access-expiry";
import { canAccessContent } from "../../../src/lib/content-access";
import { isProgramLessonAvailable, programBlockDeadline, type ProgramBlock, type ProgramBlockContent, type ProgramBlockGrant } from "../../../src/lib/program-blocks";
import { officeGroupId } from "../../../src/lib/training-groups";
import { videoObjectKey } from "../../../src/lib/video-reference";

type Row = Record<string, unknown>;
type Collections = "programs" | "tracks" | "materials" | "trainingGroups";
type Storage = {
  listPrograms: () => Promise<Array<{ id: string; data: Row }>>;
  readMany: (collection: Collections, ids: string[]) => Promise<Map<string, Row>>;
  readGrants: (programId: string) => Promise<unknown>;
  readCompleted: (materialIds: string[]) => Promise<Set<string>>;
  complete: (materialId: string, title: string) => Promise<void>;
  sign: (key: string, expiresIn: number) => Promise<string | null>;
  signAdaptive?: (key: string, expiresIn: number) => Promise<string | null>;
};

const plain = (value: unknown) => typeof value === "string" ? value : "";
export function validProgramId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\/\\]/.test(value) && value !== "." && value !== "..";
}
const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter(validProgramId))] : [];
function httpsUrl(value: unknown) {
  try { return new URL(plain(value)).protocol === "https:" ? plain(value) : ""; } catch { return ""; }
}
const denied = { status: 403, body: { message: "Чтобы открыть блок, обратитесь к куратору." } };
const ok = (body: unknown) => ({ status: 200, body });

export async function programResponse(input: Row, profile: Row | null, storage: Storage, now = Date.now, adminPreview = false) {
  if (!adminPreview && (!profile || profile.active !== true || profile.archived === true ||
      !hasCurrentAccess(profile, now()) || profile.passwordResetRequested === true ||
      (profile.claimState ?? "claimed") !== "claimed")) return denied;
  if (adminPreview && input.action === "complete") return { status: 403, body: { message: "В предпросмотре прогресс не записывается." } };
  const role = plain(profile?.trainingRole);
  if (!adminPreview && !["HEAD", "MANAGER", "EMPLOYEE", "PARTNER", "EXTERNAL"].includes(role)) return denied;
  const learner = {
    trainingRole: role,
    groupIds: ids(profile?.groupIds),
    officeIds: role === "EXTERNAL" ? [] : ids(profile?.officeIds),
    accessExpiresAtMs: typeof profile?.accessExpiresAtMs === "number" ? profile.accessExpiresAtMs : undefined,
    crmStudent: profile?.crmStudent === true,
  };
  const memberships = [...new Set([...learner.groupIds, ...learner.officeIds.map(officeGroupId)])];
  const groups = async () => adminPreview ? new Set<string>() : new Set([...(await storage.readMany("trainingGroups", memberships))]
    .filter(([, group]) => group.archived !== true).map(([id]) => id));
  const canSee = (program: Row, activeGroups: ReadonlySet<string>) => adminPreview || (program.published === true && program.archived !== true &&
    Boolean(program.audience) && canAccessContent(program.audience, learner, activeGroups));
  const summary = (id: string, program: Row) => ({
    id, title: plain(program.title), description: plain(program.description), coverUrl: httpsUrl(program.coverUrl),
    ...(adminPreview ? { state: program.archived === true ? "archived" : program.published === true ? "published" : "draft" } : {}),
  });
  if (input.action === "list") {
    const [programs, activeGroups] = await Promise.all([storage.listPrograms(), groups()]);
    return ok({ programs: programs.filter(({ data }) => canSee(data, activeGroups)).map(({ id, data }) => summary(id, data)) });
  }

  const programId = input.programId;
  if (!validProgramId(programId) || !["overview", "open", "lesson", "complete"].includes(plain(input.action))) return denied;
  const [records, activeGroups] = await Promise.all([storage.readMany("programs", [programId]), groups()]);
  const program = records.get(programId);
  if (!program || !canSee(program, activeGroups)) return denied;
  const storedBlocks = Array.isArray(program.blocks) ? program.blocks : adminPreview ? [] : null;
  if (!storedBlocks || storedBlocks.length > 12) return denied;
  const blocks = storedBlocks.filter((block): block is ProgramBlock =>
    block && validProgramId(block.trackId) && (adminPreview || Boolean(block.audience)));
  if (new Set(blocks.map((block) => block.trackId)).size !== blocks.length) return denied;
  const block = blocks.find(({ trackId }) => trackId === input.trackId);
  const overview = input.action === "overview";
  if (!overview && (!block || (!adminPreview && !canAccessContent(block.audience, learner, activeGroups)))) return denied;
  const [tracks, grants] = await Promise.all([
    storage.readMany("tracks", overview ? blocks.map(({ trackId }) => trackId) : [block!.trackId]),
    !adminPreview && role === "EXTERNAL" ? storage.readGrants(programId) : Promise.resolve(null),
  ]);
  const access = { ...learner, programBlockGrants: Array.isArray(grants) ? grants as ProgramBlockGrant[] : [] };
  const deadline = (block: ProgramBlock) => adminPreview ? Number.POSITIVE_INFINITY : programBlockDeadline({
    id: programId, audience: program.audience as ProgramBlock["audience"],
  }, block, access, activeGroups, now());
  const visibleLesson = (block: ProgramBlock, id: string, material: Row | undefined): material is Row =>
    adminPreview ? Boolean(material && (material.type === "file" || material.type === "video"))
      : isProgramLessonAvailable(block, id, material, learner, activeGroups);

  if (overview) {
    const materials = await storage.readMany("materials",
      [...new Set([...tracks.values()].flatMap((track) => ids(track.materialIds)))]);
    const teasers = blocks.flatMap((block) => {
      const track = tracks.get(block.trackId);
      if (!track || (!adminPreview && track.archived === true)) return [];
      return [{
        trackId: block.trackId, title: plain(track.title), description: plain(track.description),
        coverUrl: httpsUrl(track.coverUrl), available: deadline(block) !== null,
        lessons: ids(track.materialIds).flatMap((id) => {
          const material = materials.get(id);
          return visibleLesson(block, id, material) ? [{ title: plain(material.title) }] : [];
        }),
      }];
    });
    return ok({ program: summary(programId, program), blocks: teasers });
  }

  if (!block || deadline(block) === null) return denied;
  const track = tracks.get(block.trackId);
  if (!track || (!adminPreview && track.archived === true)) return denied;
  const lessonIds = ids(track.materialIds);
  if (input.action === "open") {
    const [materials, completed] = await Promise.all([storage.readMany("materials", lessonIds),
      adminPreview ? Promise.resolve(new Set<string>()) : storage.readCompleted(lessonIds)]);
    const lessons: ProgramBlockContent["lessons"] = lessonIds.flatMap((id) => {
      const material = materials.get(id);
      return visibleLesson(block, id, material) ? [{ id, title: plain(material.title), description: plain(material.description),
        type: material.type === "file" ? "file" : "video", completed: completed.has(id) }] : [];
    });
    const visible = new Set(lessons.map(({ id }) => id));
    const infoBlocks: ProgramBlockContent["infoBlocks"] = Array.isArray(track.infoBlocks) ? track.infoBlocks.flatMap((note) => {
      if (!note || typeof note !== "object" || note.enabled !== true || !validProgramId(note.id) ||
          (note.afterMaterialId !== "" && !visible.has(note.afterMaterialId))) return [];
      return [{ id: note.id, title: plain(note.title), text: plain(note.text), afterMaterialId: note.afterMaterialId, enabled: true }];
    }) : [];
    if (deadline(block) === null) return denied;
    return ok({ title: plain(track.title), description: plain(track.description), lessons, infoBlocks } satisfies ProgramBlockContent);
  }

  const materialId = input.materialId;
  if (!validProgramId(materialId) || !lessonIds.includes(materialId)) return denied;
  const material = (await storage.readMany("materials", [materialId])).get(materialId);
  const expiresAt = deadline(block);
  if (!visibleLesson(block, materialId, material) || expiresAt === null) return denied;
  if (input.action === "complete") {
    await storage.complete(materialId, plain(material.title));
    return ok({ materialId, completed: true });
  }
  const key = material.type === "video" ? videoObjectKey(material.url) : null;
  const remaining = Math.floor((expiresAt - now()) / 1000);
  if (remaining < 1) return denied;
  const url = key ? await storage.sign(key, Math.min(900, remaining)) : httpsUrl(material.url);
  const adaptiveUrl = key && url ? await storage.signAdaptive?.(key, remaining) : undefined;
  if (deadline(block) === null) return denied;
  if (!url) return { status: 503, body: { message: "Не удалось открыть материал." } };
  return ok({
    title: plain(material.title), description: plain(material.description), type: material.type,
    source: key ? "private-video" : "link", url, ...(adaptiveUrl ? { adaptiveUrl } : {}),
    coverUrl: httpsUrl(material.coverUrl),
    expiresAtMs: Number.isFinite(expiresAt) ? expiresAt : null,
  });
}

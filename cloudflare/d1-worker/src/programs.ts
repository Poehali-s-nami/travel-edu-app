import { hasCurrentAccess } from "../../../src/lib/access-expiry";
import { canAccessContent } from "../../../src/lib/content-access";
import { isProgramLessonAvailable, programBlockDeadline, type ProgramBlock, type ProgramBlockGrant } from "../../../src/lib/program-blocks";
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

export async function programResponse(input: Row, profile: Row | null, storage: Storage, now = Date.now) {
  if (!profile || profile.active !== true || profile.archived === true ||
      !hasCurrentAccess(profile, now()) || profile.passwordResetRequested === true ||
      (profile.claimState ?? "claimed") !== "claimed") return denied;
  const role = plain(profile.trainingRole);
  if (!["HEAD", "MANAGER", "EMPLOYEE", "PARTNER", "EXTERNAL"].includes(role)) return denied;
  const learner = {
    trainingRole: role,
    groupIds: ids(profile.groupIds),
    officeIds: role === "EXTERNAL" ? [] : ids(profile.officeIds),
    accessExpiresAtMs: typeof profile.accessExpiresAtMs === "number" ? profile.accessExpiresAtMs : undefined,
    crmStudent: profile.crmStudent === true,
  };
  const memberships = [...new Set([...learner.groupIds, ...learner.officeIds.map(officeGroupId)])];
  const groups = await storage.readMany("trainingGroups", memberships);
  const activeGroups = new Set([...groups].filter(([, group]) => group.archived !== true).map(([id]) => id));
  const canSee = (program: Row) => program.published === true && program.archived !== true &&
    Boolean(program.audience) && canAccessContent(program.audience, learner, activeGroups);
  const summary = (id: string, program: Row) => ({
    id, title: plain(program.title), description: plain(program.description), coverUrl: httpsUrl(program.coverUrl),
  });
  if (input.action === "list") {
    const programs = await storage.listPrograms();
    return ok({ programs: programs.filter(({ data }) => canSee(data)).map(({ id, data }) => summary(id, data)) });
  }

  const programId = input.programId;
  if (!validProgramId(programId)) return denied;
  const program = (await storage.readMany("programs", [programId])).get(programId);
  if (!program || !canSee(program) || !Array.isArray(program.blocks) || program.blocks.length > 12) return denied;
  const blocks = program.blocks.filter((block): block is ProgramBlock =>
    block && validProgramId(block.trackId) && Boolean(block.audience));
  if (new Set(blocks.map((block) => block.trackId)).size !== blocks.length) return denied;
  const grants = role === "EXTERNAL" ? await storage.readGrants(programId) : null;
  const access = { ...learner, programBlockGrants: Array.isArray(grants) ? grants as ProgramBlockGrant[] : [] };
  const deadline = (block: ProgramBlock) => programBlockDeadline({
    id: programId, audience: program.audience as ProgramBlock["audience"],
  }, block, access, activeGroups, now());
  const visibleLesson = (block: ProgramBlock, id: string, material: Row | undefined): material is Row =>
    isProgramLessonAvailable(block, id, material, learner, activeGroups);

  if (input.action === "overview") {
    const tracks = await storage.readMany("tracks", blocks.map((block) => block.trackId));
    const materials = await storage.readMany("materials",
      [...new Set([...tracks.values()].flatMap((track) => ids(track.materialIds)))]);
    const teasers = blocks.flatMap((block) => {
      const track = tracks.get(block.trackId);
      if (!track || track.archived === true) return [];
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

  if (input.action !== "open" && input.action !== "lesson" && input.action !== "complete") return denied;
  const block = blocks.find(({ trackId }) => trackId === input.trackId);
  if (!block || deadline(block) === null) return denied;
  const track = (await storage.readMany("tracks", [block.trackId])).get(block.trackId);
  if (!track || track.archived === true) return denied;
  const lessonIds = ids(track.materialIds);
  if (input.action === "open") {
    const materials = await storage.readMany("materials", lessonIds);
    const lessons = lessonIds.flatMap((id) => {
      const material = materials.get(id);
      return visibleLesson(block, id, material) ? [{ id, title: plain(material.title) }] : [];
    });
    const completed = await storage.readCompleted(lessons.map(({ id }) => id));
    if (deadline(block) === null) return denied;
    return ok({ title: plain(track.title), lessons: lessons.map((lesson) => ({ ...lesson, completed: completed.has(lesson.id) })) });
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
  const remaining = Math.min(900, Math.floor((expiresAt - now()) / 1000));
  if (remaining < 1) return denied;
  const url = key ? await storage.sign(key, remaining) : httpsUrl(material.url);
  if (deadline(block) === null) return denied;
  if (!url) return { status: 503, body: { message: "Не удалось открыть материал." } };
  return ok({
    title: plain(material.title), description: plain(material.description), type: material.type,
    source: key ? "private-video" : "link", url,
    coverUrl: httpsUrl(material.coverUrl),
    expiresAtMs: Number.isFinite(expiresAt) ? expiresAt : null,
  });
}

import { hasCurrentAccess } from "./access-expiry";
import { canAccessContent } from "./content-access";
import type { ContentAudience, Material, TrackInfoBlock } from "../types/material";

export type ProgramLessonRow = Pick<Material, "id" | "title" | "description" | "type"> & { completed: boolean };
export type ProgramBlockContent = { title: string; description: string; lessons: ProgramLessonRow[]; infoBlocks: TrackInfoBlock[] };

export type ProgramBlock = {
  trackId: string;
  audience: ContentAudience;
  accessMode?: "audience" | "individual";
  restrictedMaterialIds?: string[];
};

export type ProgramBlockGrant = {
  programId: string;
  trackId: string;
  expiresAtMs: number;
};

export type LearningProgram = {
  id: string;
  title: string;
  description: string;
  coverUrl: string;
  audience: ContentAudience;
  blocks: ProgramBlock[];
  published: boolean;
};

type ContentRecord = Record<string, unknown>;

export async function publishedProgramContent(
  programs: ContentRecord[],
  readTracks: (ids: string[]) => Promise<ContentRecord[]>,
) {
  const tracks = new Set<string>();
  for (const program of programs) {
    if (program.published !== true || !Array.isArray(program.blocks)) continue;
    for (const block of program.blocks) {
      const id: unknown = block?.trackId;
      if (typeof id === "string" && id.length && id.length <= 512 && !id.includes("/") && id !== "." && id !== "..") tracks.add(id);
    }
  }
  const materials = new Set<string>();
  if (tracks.size) {
    for (const track of await readTracks([...tracks])) {
      if (!Array.isArray(track.materialIds)) continue;
      for (const id of track.materialIds) if (typeof id === "string") materials.add(id);
    }
  }
  return { tracks, materials };
}

export function addProgramBlock(blocks: ProgramBlock[], trackId: string) {
  if (!trackId || blocks.some((block) => block.trackId === trackId)) return blocks;
  return [...blocks, { trackId, audience: { mode: "restricted", roles: [], groupIds: [] } } satisfies ProgramBlock];
}

export function moveProgramBlock(blocks: ProgramBlock[], from: number, to: number) {
  if (!Number.isInteger(from) || !Number.isInteger(to) ||
      from < 0 || to < 0 || from >= blocks.length || to >= blocks.length || from === to) return blocks;
  const next = [...blocks];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function setProgramBlockGrant(
  grants: ProgramBlockGrant[], programId: string, trackId: string, expiresAtMs: number | null
): ProgramBlockGrant[] {
  if (!programId || !trackId || (expiresAtMs !== null && !Number.isSafeInteger(expiresAtMs))) return grants;
  const remaining = grants.filter((grant) => grant.programId !== programId || grant.trackId !== trackId);
  return expiresAtMs === null ? remaining : [...remaining, { programId, trackId, expiresAtMs }];
}

type Learner = {
  trainingRole?: string;
  groupIds?: string[];
  officeIds?: string[];
  accessExpiresAtMs?: number | null;
  crmStudent?: boolean;
  programBlockGrants?: ProgramBlockGrant[];
};

export function programBlockDeadline(
  program: { id: string; audience?: ContentAudience; archived?: boolean },
  block: ProgramBlock,
  learner: Learner,
  activeGroupIds: ReadonlySet<string>,
  now = Date.now(),
): number | null {
  if (program.archived || !hasCurrentAccess(learner, now) ||
      !canAccessContent(program.audience, learner, activeGroupIds) ||
      !canAccessContent(block.audience, learner, activeGroupIds)) return null;

  if (learner.trainingRole !== "EXTERNAL") return Number.POSITIVE_INFINITY;
  const matches = Array.isArray(learner.programBlockGrants) ? learner.programBlockGrants.filter((grant) =>
    grant && grant.programId === program.id && grant.trackId === block.trackId) : [];
  if (!matches.length && block.accessMode === "audience") {
    return learner.accessExpiresAtMs ?? Number.POSITIVE_INFINITY;
  }
  if (matches.length !== 1) return null;
  const deadline = matches[0].expiresAtMs;
  if (!Number.isSafeInteger(deadline) || deadline <= now) return null;
  return Math.min(deadline, learner.accessExpiresAtMs ?? Number.POSITIVE_INFINITY);
}

export function isProgramLessonAvailable(
  block: ProgramBlock,
  materialId: string,
  material: ContentRecord | undefined,
  learner: Learner,
  activeGroupIds: ReadonlySet<string>,
) {
  if (!material || material.archived === true ||
      (material.type !== "video" && material.type !== "file")) return false;
  if (block.restrictedMaterialIds === undefined) return true;
  if (!Array.isArray(block.restrictedMaterialIds)) return false;
  return !block.restrictedMaterialIds.includes(materialId) ||
    (Boolean(material.audience) && canAccessContent(material.audience, learner, activeGroupIds));
}

export function programBlockTeaser(
  track: { id: string; title: string; description: string; coverUrl?: string; materialIds: string[] },
  materials: ReadonlyMap<string, { title: string; archived?: boolean }>,
  available: boolean,
) {
  return {
    trackId: track.id,
    title: track.title,
    description: track.description,
    coverUrl: track.coverUrl,
    available,
    lessons: track.materialIds.flatMap((id) => {
      const material = materials.get(id);
      return material && !material.archived ? [{ title: material.title }] : [];
    }),
  };
}

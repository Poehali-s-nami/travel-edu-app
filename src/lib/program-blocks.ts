import { hasCurrentAccess } from "./access-expiry";
import { canAccessContent } from "./content-access";
import type { ContentAudience } from "../types/material";

export type ProgramBlock = {
  trackId: string;
  audience: ContentAudience;
};

export type ProgramBlockGrant = {
  programId: string;
  trackId: string;
  expiresAtMs: number;
};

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
  const matches = learner.programBlockGrants?.filter((grant) =>
    grant.programId === program.id && grant.trackId === block.trackId);
  if (matches?.length !== 1) return null;
  const deadline = matches[0].expiresAtMs;
  if (!Number.isSafeInteger(deadline) || deadline <= now) return null;
  return Math.min(deadline, learner.accessExpiresAtMs ?? Number.POSITIVE_INFINITY);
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

import type { LearningTrack, Material, TrackInfoBlock } from "@/types/material";

export type TrackEntry<T = Material> =
  | { kind: "material"; material: T }
  | { kind: "info"; block: TrackInfoBlock };

export function getTrackEntries<T extends { id: string }>(
  track: Pick<LearningTrack, "materialIds" | "infoBlocks">,
  materials: readonly T[],
): TrackEntry<T>[] {
  const blocks = (track.infoBlocks ?? []).filter((block) => block.enabled);
  const materialsById = new Map(materials.map((material) => [material.id, material]));
  const after = new Map<string, TrackInfoBlock[]>();
  for (const block of blocks) {
    const matches = after.get(block.afterMaterialId);
    if (matches) matches.push(block);
    else after.set(block.afterMaterialId, [block]);
  }
  const entries: TrackEntry<T>[] = [];
  const appendBlocks = (afterMaterialId: string) => {
    after.get(afterMaterialId)?.forEach((block) => entries.push({ kind: "info", block }));
  };
  appendBlocks("");
  for (const id of track.materialIds) {
    const material = materialsById.get(id);
    if (material) entries.push({ kind: "material", material });
    appendBlocks(id);
  }
  // Keep notes visible if the material they followed has been removed.
  const materialIds = new Set(track.materialIds);
  blocks.filter((block) => block.afterMaterialId && !materialIds.has(block.afterMaterialId))
    .forEach((block) => entries.push({ kind: "info", block }));
  return entries;
}

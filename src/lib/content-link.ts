export type ProgramLink = { programId: string; trackId?: string; lessonId?: string };
type ContentLink = ProgramLink | { track: string } | { material: string };

export function contentLink(origin: string, target: ContentLink) {
  const url = new URL("/", origin);
  if ("programId" in target) {
    url.searchParams.set("section", "programs");
    url.searchParams.set("program", target.programId);
    if (target.trackId) url.searchParams.set("block", target.trackId);
    if (target.trackId && target.lessonId) url.searchParams.set("lesson", target.lessonId);
  } else if ("track" in target) url.searchParams.set("track", target.track);
  else url.searchParams.set("material", target.material);
  return url.href;
}

export function readProgramLink(params: URLSearchParams): ProgramLink | null {
  const valid = (id: string | null): id is string => Boolean(id && id.length <= 512 && !/[\\/]/.test(id) && id !== "." && id !== "..");
  const programId = params.get("program");
  const trackId = params.get("block");
  const lessonId = params.get("lesson");
  if (!valid(programId) || (trackId !== null && !valid(trackId)) || (lessonId !== null && (!trackId || !valid(lessonId)))) return null;
  return { programId, ...(trackId ? { trackId } : {}), ...(lessonId ? { lessonId } : {}) };
}

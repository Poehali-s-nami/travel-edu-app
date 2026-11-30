export const MAX_VIDEO_BYTES = 1024 ** 3;
export type VideoSource = "link" | "file";

export function videoObjectKey(reference: unknown): string | null {
  if (typeof reference !== "string") return null;
  return /^hetzner:(lessons\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4)$/.exec(reference)?.[1] ?? null;
}

export function videoSourceOf(value: string): VideoSource {
  return videoObjectKey(value) ? "file" : "link";
}

export function validVideoSource(source: VideoSource, value: string) {
  if (source === "file") return Boolean(videoObjectKey(value));
  try {
    const url = new URL(value.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

export const MAX_COVER_BYTES = 5_000_000;
export const COVER_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const COVER_FORMAT_MESSAGE = "Выберите JPG, PNG или WebP до 5 МБ.";

export function coverImageSrc(value?: string) {
  const source = value?.trim();
  if (!source) return undefined;
  if (source.startsWith("/") && !source.startsWith("//") && !source.includes("\\")) return source;
  try {
    const url = new URL(source);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function detectCoverFormat(bytes: Uint8Array) {
  if (bytes.length < 16) return null;
  const startsWith = (offset: number, signature: number[]) =>
    signature.every((value, index) => bytes[offset + index] === value);
  if (startsWith(0, [0xff, 0xd8, 0xff])) return { extension: "jpg", mime: "image/jpeg" };
  if (startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { extension: "png", mime: "image/png" };
  if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) {
    return { extension: "webp", mime: "image/webp" };
  }
  return null;
}

export function coverFormatFromPath(path: string) {
  const extension = /^\/covers\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.(jpg|png|webp)$/.exec(path)?.[1];
  if (extension === "jpg") return "image/jpeg";
  if (extension === "png") return "image/png";
  if (extension === "webp") return "image/webp";
  return null;
}

export function isStoredCoverUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
      Boolean(coverFormatFromPath(url.pathname));
  } catch {
    return false;
  }
}

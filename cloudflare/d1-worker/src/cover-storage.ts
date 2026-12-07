import { coverFormatFromPath, detectCoverFormat, MAX_COVER_BYTES } from "../../../src/lib/cover-image";
import { signStorageObject, type VideoStorageEnv } from "./video-storage";

async function readBoundedBody(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > MAX_COVER_BYTES) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_COVER_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function storeCover(request: Request, env: VideoStorageEnv) {
  const bytes = await readBoundedBody(request);
  if (!bytes) return { status: 413 } as const;
  const format = detectCoverFormat(bytes);
  if (!format) return { status: 400 } as const;

  const key = `covers/${crypto.randomUUID()}.${format.extension}`;
  const url = await signStorageObject(env, key, "PUT", 120, { size: bytes.byteLength, mime: format.mime });
  if (!url) return { status: 503 } as const;
  const response = await fetch(url, { method: "PUT", headers: { "content-type": format.mime }, body: bytes, redirect: "manual" });
  if (!response.ok) return { status: 503 } as const;
  return { status: 200, url: new URL(`/${key}`, request.url).href } as const;
}

export async function serveCover(path: string, env: VideoStorageEnv) {
  const mime = coverFormatFromPath(path);
  if (!mime) return new Response(null, { status: 404 });
  const url = await signStorageObject(env, path.slice(1), "GET", 120);
  if (!url) return new Response(null, { status: 503 });
  const response = await fetch(url, { redirect: "manual" });
  if (!response.ok) return new Response(null, { status: response.status === 404 ? 404 : 503 });
  if (response.headers.get("content-type") !== mime) return new Response(null, { status: 404 });
  return new Response(response.body, { headers: {
    "content-type": mime,
    "cache-control": "public, max-age=86400, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  } });
}

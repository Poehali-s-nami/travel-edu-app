import { signStorageObject, type VideoStorageEnv } from "./video-storage";

export type AdaptiveVideoEnv = VideoStorageEnv & { VIDEO_ADAPTIVE_IDS?: string };
const uuidSource = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const sourceKey = new RegExp(`^lessons/(${uuidSource})\\.mp4$`);
const pathPattern = new RegExp(`^/v1/adaptive/(${uuidSource})/(\\d{10})/([0-9a-f]{64})/(master\\.m3u8|(?:480p|720p|1080p)/(?:index\\.m3u8|part-\\d{5}\\.ts))$`);
const encoder = new TextEncoder();
const manifestLimit = 80_000;
const playbackWindowSeconds = 35 * 60;

function enabled(env: AdaptiveVideoEnv, id: string) {
  return Boolean(env.VIDEO_ADAPTIVE_IDS?.split(",").some((item) => item.trim() === id));
}

async function signatureKey(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function scope(id: string, expires: number) { return encoder.encode(`psnhub:adaptive:v1:${id}:${expires}`); }

export async function adaptiveVideoUrl(env: AdaptiveVideoEnv, key: string, expiresIn: number, origin: string, now = Date.now()) {
  const id = sourceKey.exec(key)?.[1];
  const lifetime = Math.min(playbackWindowSeconds, Math.floor(expiresIn));
  if (!id || !enabled(env, id) || !env.VIDEO_HETZNER_SECRET_KEY || !Number.isFinite(lifetime) || lifetime < 1) return null;
  const expires = Math.floor(now / 1000) + lifetime;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signatureKey(env.VIDEO_HETZNER_SECRET_KEY), scope(id, expires)));
  const digest = Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return new URL(`/v1/adaptive/${id}/${expires}/${digest}/master.m3u8`, origin).href;
}

function isSafePlaylist(text: string, master: boolean) {
  const resource = master ? /^(?:480p|720p|1080p)\/index\.m3u8$/ : /^part-\d{5}\.ts$/;
  const tags = master ? /^#EXT(?:M3U|-X-(?:VERSION|STREAM-INF|INDEPENDENT-SEGMENTS))(?:[:\w.,="-]+)?$/
    : /^#EXT(?:M3U|INF|-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|PLAYLIST-TYPE|ENDLIST|INDEPENDENT-SEGMENTS))(?:[:\w.,-]+)?$/;
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  return lines[0] === "#EXTM3U" && lines.some((line) => resource.test(line)) &&
    lines.every((line) => line.startsWith("#") ? tags.test(line) && !/URI=/i.test(line) : resource.test(line));
}

export async function serveAdaptiveVideo(request: Request, env: AdaptiveVideoEnv, headers: HeadersInit, now = Date.now()) {
  const output = new Headers(headers);
  output.set("cache-control", "private, no-store");
  output.set("x-content-type-options", "nosniff");
  const respond = (status: number) => new Response(null, { status, headers: output });
  const match = pathPattern.exec(new URL(request.url).pathname);
  if (!match || !env.VIDEO_HETZNER_SECRET_KEY) return respond(404);
  const [, id, timestamp, digest, resource] = match;
  const expires = Number(timestamp);
  const remaining = expires - Math.floor(now / 1000);
  if (!enabled(env, id) || remaining <= 0 || remaining > playbackWindowSeconds) return respond(403);
  const signature = Uint8Array.from(digest.match(/../g)!, (hex) => Number.parseInt(hex, 16));
  if (!(await crypto.subtle.verify("HMAC", await signatureKey(env.VIDEO_HETZNER_SECRET_KEY), signature, scope(id, expires)))) return respond(403);
  const signed = await signStorageObject(env, `adaptive/v1/${id}/${resource}`, "GET", Math.min(remaining, 90));
  if (!signed) return respond(503);
  const range = request.headers.get("range");
  const segment = resource.endsWith(".ts");
  const upstream = await fetch(signed, { redirect: "error", headers: segment && range ? { range } : undefined });
  if (!upstream.ok) return respond(upstream.status === 404 ? 404 : 502);
  if (!segment) {
    if (Number(upstream.headers.get("content-length")) > manifestLimit) return respond(502);
    const reader = upstream.body?.getReader();
    if (!reader) return respond(502);
    const decoder = new TextDecoder();
    let bytes = 0, text = "";
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      bytes += next.value.byteLength;
      if (bytes > manifestLimit) { await reader.cancel(); return respond(502); }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    if (!isSafePlaylist(text, resource === "master.m3u8")) return respond(502);
    output.set("content-type", "application/vnd.apple.mpegurl");
    return new Response(text, { headers: output });
  }
  output.set("content-type", "video/mp2t");
  for (const header of ["content-length", "content-range", "accept-ranges"]) {
    const value = upstream.headers.get(header);
    if (value) output.set(header, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: output });
}

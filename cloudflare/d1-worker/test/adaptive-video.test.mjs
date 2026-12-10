import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { build } = createRequire(import.meta.url)("esbuild");
const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL("../src/adaptive-video.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", write: false });
const mod = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(mod, mod.exports);
const { adaptiveVideoUrl, serveAdaptiveVideo } = mod.exports;
const id = "37e4d0a2-14b4-67f6-333e-f63c11156925";
const other = "00000000-0000-0000-0000-000000000001";
const env = { VIDEO_ADAPTIVE_IDS: `${id},${other}`, VIDEO_BUCKET: "fixture-video", VIDEO_REGION: "fsn1",
  VIDEO_HETZNER_ACCESS_KEY: "example-id", VIDEO_HETZNER_SECRET_KEY: "example-signing-secret" };
const origin = "https://api.example.invalid";

test("adaptive URLs stay scoped to the allowed video and expire at the course deadline", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Unauthorized media must not touch storage"));
  const now = Date.now();
  const url = await adaptiveVideoUrl(env, `lessons/${id}.mp4`, 45, origin, now);
  assert.equal(await adaptiveVideoUrl({ ...env, VIDEO_ADAPTIVE_IDS: "" }, `lessons/${id}.mp4`, 45, origin, now), null);
  assert.equal((await serveAdaptiveVideo(new Request(url.replace(id, other)), env, {}, now)).status, 403);
  assert.equal((await serveAdaptiveVideo(new Request(url), env, {}, now + 46_000)).status, 403);
  assert.equal((await serveAdaptiveVideo(new Request(url.replace("master.m3u8", "private.mp4")), env, {}, now)).status, 404);
  assert.equal(fetch.mock.callCount(), 0);
});

test("the signed prefix serves only local playlists and streams private segments with their range", async (t) => {
  let master = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-STREAM-INF:BANDWIDTH=997700,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2"\n480p/index.m3u8\n';
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    assert.equal(url.hostname, "fixture-video.fsn1.your-objectstorage.com");
    assert.ok(url.searchParams.has("X-Amz-Signature"));
    assert.ok(url.pathname.startsWith(`/adaptive/v1/${id}/`));
    if (url.pathname.endsWith("master.m3u8")) return new Response(master);
    if (url.pathname.endsWith("index.m3u8")) return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\npart-00000.ts\n#EXT-X-ENDLIST\n");
    assert.deepEqual(options.headers, { range: "bytes=0-1" });
    return new Response(new Uint8Array([1, 2]), { status: 206, headers: { "content-range": "bytes 0-1/10" } });
  });
  const url = await adaptiveVideoUrl(env, `lessons/${id}.mp4`, 60, origin);
  const response = await serveAdaptiveVideo(new Request(url), env, {});
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(await response.text(), master);
  const rendition = await serveAdaptiveVideo(new Request(new URL("480p/index.m3u8", url)), env, {});
  assert.match(await rendition.text(), /part-00000\.ts/);
  const segment = await serveAdaptiveVideo(new Request(new URL("480p/part-00000.ts", url), { headers: { range: "bytes=0-1" } }), env, {});
  assert.equal(segment.status, 206);
  assert.equal(segment.headers.get("content-range"), "bytes 0-1/10");
  master = master.replace("480p/index.m3u8", "https://example.invalid/leak.m3u8");
  assert.equal((await serveAdaptiveVideo(new Request(url), env, {})).status, 502);
});

test("the adaptive playback window covers a long lesson without widening the storage signature", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(new URL(input).searchParams.get("X-Amz-Expires"), "90");
    return new Response("#EXTM3U\n480p/index.m3u8\n");
  });
  const now = Date.now();
  const url = await adaptiveVideoUrl(env, `lessons/${id}.mp4`, Infinity, origin, now);
  assert.equal((await serveAdaptiveVideo(new Request(url), env, {}, now + 26 * 60_000)).status, 200);
  assert.equal((await serveAdaptiveVideo(new Request(url), env, {}, now + 35 * 60_000)).status, 403);
});

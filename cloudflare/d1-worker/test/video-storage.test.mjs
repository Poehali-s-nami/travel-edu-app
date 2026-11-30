import assert from "node:assert/strict";
import test from "node:test";
import { signVideo } from "../src/video-storage.ts";

const env = {
  VIDEO_BUCKET: "psnhub-video-pilot",
  VIDEO_REGION: "fsn1",
  VIDEO_HETZNER_ACCESS_KEY: "dummy-access",
  VIDEO_HETZNER_SECRET_KEY: "dummy-secret",
};
const key = "lessons/12345678-abcd-4321-8888-123456789abc.mp4";

test("upload and playback URLs sign different methods and required headers", async () => {
  const upload = new URL(await signVideo(env, key, "PUT", 900, 120));
  const playback = new URL(await signVideo(env, key, "GET", 30));
  assert.equal(upload.hostname, "psnhub-video-pilot.fsn1.your-objectstorage.com");
  assert.equal(upload.pathname, "/" + key);
  assert.equal(upload.searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host");
  assert.equal(playback.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.equal(playback.searchParams.get("response-cache-control"), "private, no-store");
  assert.equal(playback.searchParams.get("X-Amz-Expires"), "30");
  assert.match(upload.searchParams.get("X-Amz-Signature"), /^[a-f0-9]{64}$/);
  assert.notEqual(playback.searchParams.get("X-Amz-Signature"), upload.searchParams.get("X-Amz-Signature"));
  assert.equal(upload.href.includes(env.VIDEO_HETZNER_SECRET_KEY), false);
});

test("signing is unavailable without a configured bucket or trusted region", async () => {
  assert.equal(await signVideo({}, key, "GET", 30), null);
  assert.equal(await signVideo({ ...env, VIDEO_REGION: "untrusted" }, key, "GET", 30), null);
});

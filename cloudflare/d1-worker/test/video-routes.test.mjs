import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "cjs",
});
const compiled = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(compiled, compiled.exports);
const worker = compiled.exports.default;
const origin = "https://staging.invalid";
const adminEmail = "admin@staging.invalid";
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048, privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const env = {
  ALLOWED_ORIGINS: origin,
  ADMIN_EMAIL: adminEmail,
  FIREBASE_PROJECT_ID: "staging-fixture",
  FIREBASE_API_KEY: "fixture",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: adminEmail, private_key: privateKey }),
  VIDEO_BUCKET: "psnhub-video-fixture",
  VIDEO_REGION: "fsn1",
  VIDEO_HETZNER_ACCESS_KEY: "fixture-access",
  VIDEO_HETZNER_SECRET_KEY: "fixture-secret",
};
const id = "test-video";
const encode = (value) => Array.isArray(value)
  ? { arrayValue: { values: value.map(encode) } }
  : typeof value === "string" ? { stringValue: value }
  : typeof value === "boolean" ? { booleanValue: value }
  : { mapValue: { fields: fields(value) } };
const fields = (value) => Object.fromEntries(Object.entries(value).map(([key, val]) => [key, encode(val)]));

test("release routes limit upload and playback to authorized users", async (t) => {
  const key = "lessons/12345678-abcd-4321-8888-123456789abc.mp4";
  const material = { type: "video", url: "hetzner:" + key, audience: { mode: "restricted", groupIds: ["test-group"] } };
  const active = { active: true, claimState: "claimed", trainingRole: "MANAGER" };
  const profiles = {
    allowed: { ...active, groupIds: ["test-group"] },
    denied: { ...active, groupIds: ["other-group"] },
    archived: { ...active, groupIds: ["test-group"], archived: true },
    reset: { ...active, groupIds: ["test-group"], passwordResetRequested: true },
  };
  let groupArchived = false;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const { idToken } = JSON.parse(init.body);
      if (idToken === "admin") return Response.json({ users: [{ localId: "admin", email: adminEmail }] });
      if (!Object.hasOwn(profiles, idToken)) return new Response(null, { status: 403 });
      return Response.json({ users: [{ localId: idToken }] });
    }
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    assert.equal(url.hostname, "firestore.googleapis.com");
    assert.match(url.pathname, /^\/v1\/projects\/staging-fixture\//);
    const [, collection, docId] = url.pathname.split("/").slice(-3);
    const doc = collection === "accessUsers" ? profiles[docId]
      : collection === "trainingGroups" && docId === "test-group" ? { archived: groupArchived }
      : collection === "materials" && docId === id ? material : null;
    return doc ? Response.json({ fields: fields(doc) }) : new Response(null, { status: 404 });
  });
  async function call(path, session, body) {
    return worker.fetch(new Request(origin + path, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...(session ? { authorization: "Bearer " + session } : {}) },
      body: JSON.stringify(body),
    }), env);
  }

  assert.equal((await call("/admin/video-upload", "allowed", { size: 1 })).status, 403);
  assert.equal((await call("/admin/video-upload", "admin", { size: 5_000_000_001 })).status, 400);
  const upload = await call("/admin/video-upload", "admin", { size: 5_000_000_000 });
  assert.equal(upload.status, 200);
  const { url: putUrl, reference } = await upload.json();
  assert.match(reference, /^hetzner:lessons\/[a-f0-9-]{36}\.mp4$/);
  assert.equal(new URL(putUrl).searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host");

  const play = (session) => call("/v1/video-playback", session, { materialId: id });
  assert.equal((await play()).status, 401);
  for (const session of ["denied", "archived", "reset"]) assert.equal((await play(session)).status, 403);
  const allowed = await play("allowed");
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
  const { url: getUrl } = await allowed.json();
  assert.equal(new URL(getUrl).pathname, "/" + key);
  groupArchived = true;
  assert.equal((await play("allowed")).status, 403);
  assert.equal((await play("admin")).status, 200);
  material.url = "https://www.youtube.com/watch?v=example";
  assert.equal((await play("admin")).status, 403, "legacy links do not use the private video API");
});

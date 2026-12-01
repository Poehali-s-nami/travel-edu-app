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

test("cover upload verifies admin, image format and size; the image route cannot serve video objects", async (t) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKtcAAAAASUVORK5CYII=", "base64");
  const stored = new Map();
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const { idToken } = JSON.parse(init.body);
      return Response.json({ users: [{ localId: idToken, email: idToken === "admin" ? adminEmail : "student@staging.invalid" }] });
    }
    assert.equal(url.hostname, "psnhub-video-fixture.fsn1.your-objectstorage.com");
    assert.match(url.pathname, /^\/covers\/[\da-f-]{36}\.png$/);
    assert.ok(url.searchParams.has("X-Amz-Signature"));
    if (init?.method === "PUT") {
      assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host");
      assert.equal(init.headers["content-type"], "image/png");
      assert.deepEqual(Buffer.from(init.body), png);
      stored.set(url.pathname, init.body);
      return new Response(null, { status: 200 });
    }
    const body = stored.get(url.pathname);
    return body ? new Response(body, { headers: { "content-type": "image/png" } }) : new Response(null, { status: 404 });
  });
  const upload = (body, token) => worker.fetch(new Request(origin + "/admin/cover-upload", {
    method: "POST", body, headers: { "content-type": "application/octet-stream",
      ...(token ? { authorization: "Bearer " + token } : {}) }
  }), env);
  assert.equal((await upload(png)).status, 403);
  assert.equal((await upload(png, "student")).status, 403);
  assert.equal((await upload("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "admin")).status, 400);
  assert.equal((await upload(new Uint8Array(5_000_001), "admin")).status, 413);
  const accepted = await upload(png, "admin");
  assert.equal(accepted.status, 200);
  const { url } = await accepted.json();
  assert.equal(new URL(url).origin, origin);
  assert.equal(new URL(url).search, "");
  const displayed = await worker.fetch(new Request(url), env);
  assert.equal(displayed.status, 200);
  assert.equal(displayed.headers.get("content-type"), "image/png");
  assert.equal(displayed.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await displayed.arrayBuffer()), png);
  assert.equal((await worker.fetch(new Request(origin + "/covers/12345678-abcd-4321-8888-123456789abc.mp4"), env)).status, 404);
  assert.equal(stored.size, 1);
});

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

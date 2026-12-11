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
  : typeof value === "number" ? { integerValue: String(value) }
  : typeof value === "boolean" ? { booleanValue: value }
  : { mapValue: { fields: fields(value) } };
const fields = (value) => Object.fromEntries(Object.entries(value).map(([key, val]) => [key, encode(val)]));

test("activity totals are administrator-only and anonymous opens cannot be recorded", async (t) => {
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(new URL(input).hostname, "identitytoolkit.googleapis.com");
    const { idToken } = JSON.parse(init.body);
    return Response.json({ users: [{ localId: idToken, email: idToken === "admin" ? adminEmail : "learner@staging.invalid" }] });
  });
  let reads = 0;
  const totals = { active: 3, views: 5, completed: 2 };
  const db = { prepare: () => { reads++; return { bind: () => ({ first: async () => totals }) }; } };
  const request = (path, token, details) => worker.fetch(new Request(origin + path, {
    method: "POST", body: JSON.stringify({ from: "2025-12-01", to: "2025-12-11", ...details }),
    headers: token ? { authorization: `Bearer ${token}` } : {}
  }), { ...env, DB: db });
  assert.equal((await request("/admin/activity")).status, 403);
  assert.equal((await request("/admin/activity", "learner")).status, 403);
  assert.equal((await request("/admin/activity", "learner", { metric: "active", userId: "other" })).status, 403);
  assert.equal((await request("/v1/material-open")).status, 401);
  assert.equal(reads, 0);
  const response = await request("/admin/activity", "admin");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), totals);
  assert.equal(reads, 1);
});

test("cover upload verifies admin, image format and size; the image route cannot serve video objects", async (t) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKtcAAAAASUVORK5CYII=", "base64");
  const stored = new Map();
  let redirectStorage = false;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const { idToken } = JSON.parse(init.body);
      return Response.json({ users: [{ localId: idToken, email: idToken === "admin" ? adminEmail : "student@staging.invalid" }] });
    }
    assert.equal(url.hostname, "psnhub-video-fixture.fsn1.your-objectstorage.com");
    assert.match(url.pathname, /^\/covers\/[\da-f-]{36}\.png$/);
    assert.ok(url.searchParams.has("X-Amz-Signature"));
    assert.equal(init.redirect, "manual");
    if (redirectStorage) return new Response(null, { status: 307, headers: { location: "https://elsewhere.invalid" } });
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
  redirectStorage = true;
  assert.equal((await upload(png, "admin")).status, 503);
  assert.equal((await worker.fetch(new Request(url), env)).status, 503);
  assert.equal(stored.size, 1);
});

test("stored video verification is admin only, checks metadata, and never returns signed URLs", async (t) => {
  const reference = "hetzner:lessons/12345678-abcd-4321-8888-123456789abc.mp4";
  let storageCalls = 0;
  let storageStatus = 200;
  let rangeStatus = 307;
  let rangeSize = 42;
  let mime = "video/mp4";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const { idToken } = JSON.parse(init.body);
      return Response.json({ users: [{ localId: idToken, email: idToken === "admin" ? adminEmail : "student@staging.invalid" }] });
    }
    ++storageCalls;
    assert.equal(url.hostname, "psnhub-video-fixture.fsn1.your-objectstorage.com");
    assert.equal(url.pathname, "/" + reference.slice("hetzner:".length));
    assert.ok(url.searchParams.has("X-Amz-Signature"));
    assert.equal(init.redirect, "manual");
    if (init.method !== "HEAD") {
      assert.equal(init.headers.range, "bytes=0-0");
      return new Response(null, { status: rangeStatus, headers: {
        "content-type": mime, "content-range": "bytes 0-0/" + rangeSize,
      } });
    }
    return new Response(null, { status: storageStatus, headers: { "content-type": mime, "content-length": "42" } });
  });
  const verify = (references, token = "admin") => worker.fetch(new Request(origin + "/admin/video-verify-objects", {
    method: "POST", body: JSON.stringify({ references }),
    headers: { "content-type": "application/json", authorization: "Bearer " + token }
  }), env);
  assert.equal((await verify([reference], "student")).status, 403);
  assert.equal((await verify(["https://example.com/movie.mp4"])).status, 400);
  assert.equal((await verify([reference, reference])).status, 400);
  assert.equal(storageCalls, 0);
  const success = await verify([reference]);
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await success.json(), { verified: 1 });
  mime = "text/html";
  assert.equal((await verify([reference])).status, 422);
  storageStatus = 404;
  assert.equal((await verify([reference])).status, 422);
  storageStatus = 307;
  assert.equal((await verify([reference])).status, 503);
  mime = "video/mp4";
  rangeStatus = 206;
  assert.deepEqual(await (await verify([reference])).json(), { verified: 1 });
  rangeSize = 5_000_000_001;
  assert.equal((await verify([reference])).status, 422);
  rangeStatus = 200;
  assert.equal((await verify([reference])).status, 503);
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

test("program route uses live group and per-block expiry and only returns teaser fields for locked blocks", async (t) => {
  const now = Date.now();
  const audience = { mode: "restricted", roles: [], groupIds: ["students"] };
  const key = "lessons/12345678-abcd-4321-8888-123456789abc.mp4";
  const profile = { trainingRole: "EXTERNAL", active: true, claimState: "claimed",
    groupIds: ["students"], crmStudent: true };
  const adminProfile = { hubAdmin: true, active: true, claimState: "claimed", passwordResetRequested: false,
    passwordChangedAt: "2026-01-01T08:00:00Z", trainingRole: "ADMIN" };
  const session = (uid, provider, psnImpersonation = false) =>
    `fixture.${Buffer.from(JSON.stringify({ uid, firebase: { sign_in_provider: provider }, psnImpersonation })).toString("base64url")}.fixture`;
  const passwordAdmin = session("delegated", "password");
  const records = new Map(Object.entries({
    "programs/course": { title: "Course", published: true, audience, blocks: [
      { trackId: "base", audience }, { trackId: "marketing", audience }, { trackId: "directions", audience },
    ] },
    "programs/draft": { title: "Draft", published: false, audience },
    "programs/archive": { title: "Archive", archived: true, audience, blocks: [
      { trackId: "old-track", audience, restrictedMaterialIds: ["old-lesson"] },
    ] },
    "tracks/old-track": { title: "Old track", archived: true, materialIds: ["old-lesson"] },
    "materials/old-lesson": { title: "Old lesson", archived: true, type: "file", url: "https://private.invalid/old" },
    "tracks/base": { title: "Base", materialIds: ["base-lesson"], testUrl: "https://private.invalid/test" },
    "tracks/marketing": { title: "Marketing", description: "Block overview", materialIds: ["marketing-lesson", "archived"], infoBlocks: [
      { id: "handbook", title: "Notice", text: "Read before starting", enabled: true, afterMaterialId: "" },
      { id: "archived-note", title: "Archived lesson note", text: "private.invalid", enabled: true, afterMaterialId: "archived" },
      { id: "disabled-note", title: "Disabled note", text: "", enabled: false, afterMaterialId: "" },
    ] },
    "tracks/directions": { title: "Directions", materialIds: ["directions-lesson"] },
    "materials/base-lesson": { title: "Lesson 1", type: "file", url: "https://private.invalid/base" },
    "materials/marketing-lesson": { title: "Lesson 2", type: "video", description: "Lesson overview", url: "hetzner:" + key },
    "materials/directions-lesson": { title: "Lesson 3", type: "file", url: "https://private.invalid/directions" },
    "materials/archived": { title: "Archived lesson", archived: true },
    "trainingGroups/students": { archived: false },
    "accessUsers/learner": profile,
    "accessUsers/outsider": { ...profile, groupIds: [] },
    "accessUsers/reset": { ...profile, passwordResetRequested: true },
    "accessUsers/delegated": adminProfile,
    "programAccess/learner/programs/course": { grants: [
      { programId: "course", trackId: "base", expiresAtMs: now },
      { programId: "course", trackId: "marketing", expiresAtMs: now + 60_000 },
    ] },
  }));
  const root = "projects/staging-fixture/databases/(default)/documents";
  const doc = (path) => ({ name: root + "/" + path, fields: fields(records.get(path)) });

  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const { idToken } = JSON.parse(init.body);
      const localId = idToken.startsWith("fixture.") ? JSON.parse(Buffer.from(idToken.split(".")[1], "base64url")).uid : idToken;
      return Response.json({ users: [{ localId, ...(localId === "owner" ? { email: adminEmail } : {}) }] });
    }
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture" });
    assert.equal(url.hostname, "firestore.googleapis.com");
    if (url.pathname.endsWith(":batchGet")) {
      const { documents, mask } = JSON.parse(init.body);
      return Response.json(documents.map((name) => {
        const path = name.slice(root.length + 1);
        if (!records.has(path)) return { missing: name };
        const found = doc(path);
        if (mask) found.fields = Object.fromEntries(Object.entries(found.fields).filter(([field]) => mask.fieldPaths.includes(field)));
        return { found };
      }).reverse());
    }
    const path = decodeURIComponent(url.pathname.slice(("/v1/" + root + "/").length));
    if (path === "programs") return Response.json({ documents: [doc("programs/course"), doc("programs/draft"), doc("programs/archive")] });
    return records.has(path) ? Response.json(doc(path)) : new Response(null, { status: 404 });
  });

  const call = (action, payload = {}, session = "learner") => worker.fetch(new Request(origin + "/v1/programs", {
    method: "POST", headers: { origin, "content-type": "application/json",
      ...(session ? { authorization: "Bearer " + session } : {}) },
    body: JSON.stringify({ action, programId: "course", ...payload }),
  }), env);
  assert.equal((await call("list", {}, "")).status, 401);
  assert.equal((await call("list", {}, "reset")).status, 403);
  assert.deepEqual((await (await call("list")).json()).programs.map(({ id }) => id), ["course"]);
  assert.deepEqual((await (await call("list", {}, "outsider")).json()).programs, []);
  assert.equal((await call("overview", {}, "outsider")).status, 403);
  assert.equal((await call("overview", { programId: "draft" })).status, 403);
  const preview = { adminPreview: true };
  assert.equal((await call("list", preview, session("learner", "password"))).status, 403);
  assert.equal((await call("list", preview, session("delegated", "custom"))).status, 403);
  assert.equal((await call("list", preview, session("delegated", "password", true))).status, 403);
  for (const admin of ["owner", passwordAdmin]) {
    const result = await call("list", preview, admin);
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).programs.map(({ id, state }) => [id, state]),
      [["course", "published"], ["draft", "draft"], ["archive", "archived"]]);
    assert.equal((await call("overview", { ...preview, programId: "draft" }, admin)).status, 200);
    const archive = { ...preview, programId: "archive", trackId: "old-track" };
    const block = await call("open", archive, admin);
    assert.equal(block.status, 200);
    assert.deepEqual((await block.json()).lessons.map(({ id }) => id), ["old-lesson"]);
    const lesson = await call("lesson", { ...archive, materialId: "old-lesson" }, admin);
    assert.equal(lesson.status, 200);
    assert.equal((await lesson.json()).url, "https://private.invalid/old");
    assert.equal((await call("complete", { ...archive, materialId: "old-lesson" }, admin)).status, 403);
  }
  const overview = await call("overview");
  assert.equal(overview.headers.get("cache-control"), "private, no-store");
  const body = await overview.text();
  assert.doesNotMatch(body, /private\.invalid|hetzner:|base-lesson|marketing-lesson|Archived lesson|Lesson overview|Notice/);
  assert.deepEqual(JSON.parse(body).blocks.map(({ available, lessons }) => [available, lessons[0].title]),
    [[false, "Lesson 1"], [true, "Lesson 2"], [false, "Lesson 3"]]);
  assert.equal((await call("open", { trackId: "base" })).status, 403);
  assert.equal((await call("open", { trackId: "directions" })).status, 403);
  const open = await (await call("open", { trackId: "marketing" })).json();
  assert.deepEqual(open, {
    title: "Marketing", description: "Block overview",
    lessons: [{ id: "marketing-lesson", title: "Lesson 2", description: "Lesson overview", type: "video", completed: false }],
    infoBlocks: [{ id: "handbook", title: "Notice", text: "Read before starting", enabled: true, afterMaterialId: "" }],
  });
  assert.equal((await call("lesson", { trackId: "marketing", materialId: "base-lesson" })).status, 403);
  const request = { trackId: "marketing", materialId: "marketing-lesson" };
  const lesson = await call("lesson", request);
  assert.equal(lesson.status, 200);
  const signed = new URL((await lesson.json()).url);
  assert.equal(signed.pathname, "/" + key);
  assert.ok(Number(signed.searchParams.get("X-Amz-Expires")) > 0 && Number(signed.searchParams.get("X-Amz-Expires")) <= 60);
  records.get("trainingGroups/students").archived = true;
  assert.equal((await call("lesson", request)).status, 403);
  records.get("trainingGroups/students").archived = false;
  records.get("programAccess/learner/programs/course").grants.pop();
  assert.equal((await call("lesson", request)).status, 403);
});

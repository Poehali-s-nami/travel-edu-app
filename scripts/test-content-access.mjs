import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(relativePath, dependencies = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled)(
    (name) => {
      if (!(name in dependencies)) throw new Error(`Unexpected import: ${name}`);
      return dependencies[name];
    }, module, module.exports
  );
  return module.exports;
}

const groups = load("../src/lib/training-groups.ts");
const expiry = load("../src/lib/access-expiry.ts");
const videoReference = load("../src/lib/video-reference.ts");
const { currentCatalogItem } = load("../src/lib/current-catalog-item.ts");
const contentAccess = load("../src/lib/content-access.ts", { "./training-groups": groups });
const adminAccess = load("../src/lib/admin-access.ts");
const programBlocks = load("../src/lib/program-blocks.ts", { "./content-access": contentAccess, "./access-expiry": expiry });
const { audienceGroupIds, canAccessContent } = contentAccess;
const heads = { mode: "restricted", roles: ["HEAD"], groupIds: [] };

test("an open lesson or track requires a confirmed catalog and the current record", () => {
  const old = { id: "paid", title: "Old" };
  const current = { id: "paid", title: "Updated" };
  assert.equal(currentCatalogItem(old, [current], false), null);
  assert.equal(currentCatalogItem(old, [], true), null);
  assert.equal(currentCatalogItem(old, [{ ...current, archived: true }], true), null);
  assert.equal(currentCatalogItem(old, [current], true), current);
});

test("legacy and everyone content stays visible", () => {
  assert.equal(canAccessContent(undefined, {}, new Set()), true);
  assert.equal(canAccessContent({ mode: "everyone", roles: [], groupIds: [] }, {}, new Set()), true);
});

test("head-only program is not visible to other roles", () => {
  assert.equal(canAccessContent(heads, { trainingRole: "HEAD" }, new Set()), true);
  assert.equal(canAccessContent(heads, { trainingRole: "MANAGER" }, new Set()), false);
  assert.equal(canAccessContent(heads, {}, new Set()), false);
});

test("active manual and office groups grant access, archived groups do not", () => {
  const officeId = groups.officeGroupId("42");
  const audience = { mode: "restricted", roles: [], groupIds: ["pilot", officeId] };
  assert.equal(canAccessContent(audience, { groupIds: ["pilot"] }, new Set(["pilot"])), true);
  assert.equal(canAccessContent(audience, { officeIds: ["42"] }, new Set([officeId])), true);
  assert.equal(canAccessContent(audience, { officeIds: ["42"] }, new Set()), false);
  assert.equal(canAccessContent(audience, { groupIds: ["other"] }, new Set(["pilot"])), false);
});

test("empty or damaged restricted audience fails closed", () => {
  assert.equal(canAccessContent({ mode: "restricted", roles: [], groupIds: [] }, { trainingRole: "HEAD" }, new Set()), false);
  assert.equal(canAccessContent({ mode: "unknown", roles: ["HEAD"], groupIds: [] }, { trainingRole: "HEAD" }, new Set()), false);
});

test("course deadline is inclusive in Kazakhstan and fails closed without a valid expiry", () => {
  const expires = expiry.courseAccessEnd("2026-12-31");
  assert.equal(new Date(expires).toISOString(), "2026-12-31T19:00:00.000Z");
  assert.equal(expiry.courseAccessDate(expires), "2026-12-31");
  assert.ok(Number.isNaN(expiry.courseAccessEnd("2026-02-30")));
  const learner = { trainingRole: "EXTERNAL", accessExpiresAtMs: expires };
  assert.equal(expiry.hasCurrentAccess(learner, expires - 1), true);
  assert.equal(expiry.hasCurrentAccess(learner, expires), false);
  assert.equal(expiry.hasCurrentAccess({ trainingRole: "EXTERNAL" }), false);
  assert.equal(expiry.hasCurrentAccess({ trainingRole: "EXTERNAL", crmStudent: true }), true);
  assert.equal(expiry.hasCurrentAccess({ ...learner, crmStudent: true }, expires), false);
  assert.equal(expiry.hasCurrentAccess({ trainingRole: "MANAGER" }), true);
});

test("external learners need explicit role or group access", () => {
  const learner = { trainingRole: "EXTERNAL", groupIds: ["basic"] };
  assert.equal(canAccessContent(undefined, learner, new Set()), false);
  assert.equal(canAccessContent({ mode: "everyone" }, learner, new Set()), false);
  assert.equal(canAccessContent({ mode: "restricted", roles: ["EXTERNAL"] }, learner, new Set()), true);
  assert.equal(canAccessContent({ mode: "restricted", groupIds: ["premium"] }, learner, new Set(["premium"])), false);
  const office = groups.officeGroupId("42");
  assert.equal(canAccessContent({ mode: "restricted", groupIds: [office] },
    { ...learner, officeIds: ["42"] }, new Set([office])), false);
});

test("staff and selected groups preserves employee visibility and rejects other externals", () => {
  const audience = { mode: "staff_and_groups", roles: ["EXTERNAL"], groupIds: ["pilot"] };
  const active = new Set(["pilot"]);
  const member = { trainingRole: "EXTERNAL", groupIds: ["pilot"] };
  assert.equal(canAccessContent(audience, { trainingRole: "MANUAL_REVIEW" }, new Set()), true);
  assert.equal(canAccessContent(audience, member, active), true);
  assert.equal(canAccessContent(audience, { trainingRole: "EXTERNAL", groupIds: ["other"] }, active), false);
  assert.equal(canAccessContent(audience, member, new Set()), false);
  assert.equal(canAccessContent({ ...audience, mode: "everyone" }, member, active), false);
  assert.deepEqual(audienceGroupIds({ ...audience, mode: "everyone" }), []);
});

test("content API returns only permitted documents and hides tracks with unavailable lessons", async () => {
  const route = load("../src/app/api/content/route.ts", {
    "next/server": { NextResponse: { json: (data, options = {}) => ({ data, status: options.status ?? 200 }) } },
    "@/lib/content-access": contentAccess,
    "@/lib/access-expiry": expiry,
    "@/lib/training-groups": groups,
    "@/lib/program-blocks": programBlocks,
    "@/lib/admin-access": adminAccess
  });
  const previousFetch = globalThis.fetch;
  const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const previousAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const value = (input) => {
    if (typeof input === "number") return { integerValue: String(input) };
    if (typeof input === "string") return { stringValue: input };
    if (typeof input === "boolean") return { booleanValue: input };
    if (Array.isArray(input)) return { arrayValue: { values: input.map(value) } };
    return { mapValue: { fields: Object.fromEntries(Object.entries(input).map(([key, item]) => [key, value(item)])) } };
  };
  const document = (collection, id, fields) => ({ name: `projects/test/databases/(default)/documents/${collection}/${id}`,
    fields: Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, value(item)])) });
  const response = (data) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  let revision = "first";
  let role = "MANAGER";
  let accessExpiresAtMs = 0;
  let crmStudent = false;
  let published = false;
  let catalogReads = 0;
  let groupArchived = false;
  let groupIds = ["pilot"];
  let authEmail = "user@example.com";
  const mediaKey = "lessons/12345678-abcd-4321-8888-123456789abc.mp4";

  try {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "test@example.com", private_key: "-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----" });
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { randomUUID: () => mediaKey.slice(8, -4), subtle: {
      importKey: async () => ({}), sign: async () => Uint8Array.from([1]).buffer
    } } });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("accounts:lookup")) return response({ users: [{ localId: "uid-1", email: authEmail }] });
      if (url.includes("oauth2.googleapis.com/token")) return response({ access_token: "service-token" });
      if (url.endsWith("/accessUsers/uid-1")) return response(document("accessUsers", "uid-1", {
        active: true, archived: false, claimState: "claimed", trainingRole: role, groupIds, crmStudent,
        ...(accessExpiresAtMs == null ? {} : { accessExpiresAtMs })
      }));
      if (url.endsWith("/catalogMeta/current")) return response(document("catalogMeta", "current", { revision }));
      if (url.includes("/programs?")) return response({ documents: [
        document("programs", "premium", { published, blocks: [{ trackId: "paid-track" }] })
      ] });
      if (url.endsWith("/tracks/paid-track")) return response(document("tracks", "paid-track", { materialIds: ["pilot", "video"] }));
      if (url.endsWith("documents:batchGet")) return response(JSON.parse(init.body).documents.map(() => ({
        found: document("tracks", "paid-track", { materialIds: ["pilot", "video"] })
      })));
      if (url.includes("/materials?")) { catalogReads += 1; return response({ documents: [
        document("materials", "public", { title: "Public", archived: false }),
        document("materials", "head", { title: "Head", archived: false, audience: { mode: "restricted", roles: ["HEAD"], groupIds: [] } }),
        document("materials", "pilot", { title: "Pilot", archived: false, audience: { mode: "staff_and_groups", roles: [], groupIds: ["pilot"] } })
      ] }); }
      if (url.includes("/tracks?")) { catalogReads += 1; return response({ documents: [
        document("tracks", "head-track", { title: "Head track", archived: false, materialIds: ["head"], audience: { mode: "restricted", roles: ["HEAD"], groupIds: [] } }),
        document("tracks", "incomplete-track", { title: "Incomplete track", archived: false, materialIds: ["public", "head", "pilot"], audience: { mode: "restricted", roles: [], groupIds: ["pilot"] } }),
        document("tracks", "pilot-track", { title: "Pilot track", archived: false, materialIds: ["public", "pilot"], audience: { mode: "restricted", roles: [], groupIds: ["pilot"] } }),
        document("tracks", "paid-track", { archived: false, materialIds: ["pilot"], audience: { mode: "restricted", roles: ["EXTERNAL"], groupIds: [] } })
      ] }); }
      if (url.endsWith("/materials/video")) return response(document("materials", "video", {
        type: "video", url: `hetzner:${mediaKey}`, audience: { mode: "staff_and_groups", groupIds: ["pilot"] }
      }));
      if (url.endsWith("/trainingGroups/pilot")) return response(document("trainingGroups", "pilot", { archived: groupArchived }));
      throw new Error(`Unexpected request: ${url}`);
    };
    const result = await route.GET(new Request("https://example.com/api/content", { headers: { authorization: "Bearer valid-token" } }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.materials.map((item) => item.id), ["public", "pilot"]);
    assert.deepEqual(result.data.tracks.map((item) => item.id), ["pilot-track"]);
    assert.deepEqual(result.data.tracks[0].materialIds, ["public", "pilot"]);
    assert.equal(catalogReads, 2);

    role = "HEAD";
    const headResult = await route.GET(new Request("https://example.com/api/content", { headers: { authorization: "Bearer valid-token" } }));
    assert.deepEqual(headResult.data.materials.map((item) => item.id), ["public", "head", "pilot"]);
    assert.equal(catalogReads, 2, "Changing roles must reuse only the unfiltered catalog");

    role = "MANAGER";
    const managerAgain = await route.GET(new Request("https://example.com/api/content", { headers: { authorization: "Bearer valid-token" } }));
    assert.deepEqual(managerAgain.data.materials.map((item) => item.id), ["public", "pilot"]);
    assert.equal(catalogReads, 2);

    role = "EXTERNAL";
    const query = () => route.GET(new Request("https://example.com/api/content", { headers: { authorization: "Bearer valid-token" } }));
    assert.equal((await query()).status, 403);
    accessExpiresAtMs = Date.now() + 60_000;
    const learner = await query();
    assert.deepEqual(learner.data.materials.map((item) => item.id), ["pilot"]);
    assert.deepEqual(learner.data.tracks.map((item) => item.id), ["paid-track"]);
    const signed = [];
    const worker = load("../cloudflare/d1-worker/src/index.ts", {
      "./migration-cleanup": {},
      "./scheduled-sync": {},
      "./programs": {},
      "./crm-import-jobs": {},
      "./activity": {},
      "./adaptive-video": { adaptiveVideoUrl: async () => null },
      "../../../src/lib/crm-import-engine": {},
      "../../../src/lib/access-expiry": expiry,
      "../../../src/lib/cover-image": load("../src/lib/cover-image.ts"),
      "./cover-storage": {},
      "../../../src/lib/content-access": contentAccess,
      "../../../src/lib/admin-access": adminAccess,
      "../../../src/lib/training-groups": groups,
      "../../../src/lib/video-reference": videoReference,
      "../../../src/lib/program-blocks": programBlocks,
      "./video-storage": { signVideo: (_env, key, method, duration, size) => {
        signed.push({ key, method, duration, size });
        return "https://storage.example/signed";
      } }
    }).default;
    const groupAudience = { mode: "staff_and_groups", groupIds: ["pilot"] };
    const row = (id, data) => ({ id, data_json: JSON.stringify(data) });
    const workerEnv = {
      ADMIN_EMAIL: "admin@example.com",
      ALLOWED_ORIGINS: "https://example.com",
      FIREBASE_PROJECT_ID: "test",
      FIREBASE_API_KEY: "test",
      FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      DB: { prepare: (sql) => ({ all: async () => ({ results:
        sql.includes("training_groups") ? [{ id: "pilot", archived: Number(groupArchived) }] :
        sql.includes("FROM tracks") ? [
          row("group-track", { audience: groupAudience, materialIds: ["pilot"] }),
          row("missing-lesson", { audience: groupAudience, materialIds: ["public"] }),
          row("other-tier", { audience: { mode: "restricted", groupIds: ["premium"] }, materialIds: ["pilot"] })
        ] : [row("public", {}), row("pilot", { audience: groupAudience })]
      }) }) }
    };
    const workerRequest = (path, init) => worker.fetch(new Request("https://example.com/v1/" + path, {
      headers: { authorization: "Bearer valid-token" }, ...init
    }), workerEnv);
    const workerCatalog = await workerRequest("catalog");
    assert.equal(workerCatalog.status, 200);
    assert.deepEqual((await workerCatalog.json()).tracks.map(({ id }) => id), ["group-track"]);
    const playback = () => workerRequest("video-playback", { method: "POST", body: '{"materialId":"video","key":"ignored"}' });
    const approved = await playback();
    assert.equal(approved.status, 200);
    assert.equal(approved.headers.get("cache-control"), "private, no-store");
    assert.equal(signed[0].key, mediaKey);
    assert.equal(signed[0].method, "GET");
    assert.ok(signed[0].duration > 0 && signed[0].duration <= 60);
    groupIds = ["other"];
    assert.deepEqual((await query()).data.materials, []);
    assert.deepEqual((await (await workerRequest("catalog")).json()).tracks, []);
    assert.equal((await playback()).status, 403);
    groupIds = ["pilot"];
    groupArchived = true;
    assert.deepEqual((await query()).data.tracks, []);
    assert.deepEqual((await (await workerRequest("catalog")).json()).tracks, []);
    assert.equal((await playback()).status, 403);
    groupArchived = false;
    accessExpiresAtMs = Date.now();
    assert.equal((await playback()).status, 403);
    assert.equal(signed.length, 1);

    const upload = (size) => worker.fetch(new Request("https://example.com/admin/video-upload", {
      method: "POST", body: JSON.stringify({ size }), headers: { authorization: "Bearer valid-token" }
    }), workerEnv);
    assert.equal((await upload(100)).status, 403);
    authEmail = workerEnv.ADMIN_EMAIL;
    assert.equal((await upload(5_000_000_001)).status, 400);
    const accepted = await upload(2 ** 31);
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).reference, `hetzner:${mediaKey}`);
    assert.equal(signed[1].method, "PUT");
    assert.equal(signed[1].size, 2 ** 31);
    authEmail = "user@example.com";
    assert.equal((await workerRequest("catalog")).status, 403);
    assert.equal((await workerRequest("complete-progress", { method: "POST", body: '{"materialId":"pilot"}' })).status, 403);
    accessExpiresAtMs = Date.now() + 60_000;
    assert.equal((await workerRequest("catalog")).status, 200);
    assert.equal((await playback()).status, 200);
    crmStudent = true;
    accessExpiresAtMs = null;
    assert.deepEqual((await query()).data.materials.map(({ id }) => id), ["pilot"]);
    assert.equal((await workerRequest("catalog")).status, 200);
    assert.equal((await playback()).status, 200);
    assert.equal(signed.at(-1).duration, 900);
    published = true;
    assert.deepEqual((await query()).data, { materials: [], tracks: [] });
    assert.deepEqual(await (await workerRequest("catalog")).json(), { materials: [], tracks: [] });
    assert.equal((await playback()).status, 403);
    assert.equal((await workerRequest("complete-progress", { method: "POST", body: '{"materialId":"video"}' })).status, 403);
    crmStudent = false;

    role = "MANAGER";
    revision = "second";
    const refreshed = await route.GET(new Request("https://example.com/api/content", { headers: { authorization: "Bearer valid-token" } }));
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.data.materials.some(({ id }) => id === "pilot"));
    assert.equal((await playback()).status, 200);
    assert.equal(catalogReads, 4, "A content edit must reload both collections");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousCrypto) Object.defineProperty(globalThis, "crypto", previousCrypto);
    if (previousAccount === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = previousAccount;
  }
});

import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { build } = createRequire(new URL("../cloudflare/d1-worker/package.json", import.meta.url))("esbuild");
const project = "intro-local-test";
const adminEmail = "admin@intro.invalid";
const origin = "https://intro.invalid";
const database = `projects/${project}/databases/(default)/documents`;
const workerEnv = {
  ALLOWED_ORIGINS: origin,
  ADMIN_EMAIL: adminEmail,
  FIREBASE_PROJECT_ID: project,
  FIREBASE_API_KEY: "local-test",
  VIDEO_BUCKET: "intro-local-fixture",
  VIDEO_REGION: "fsn1",
  VIDEO_HETZNER_ACCESS_KEY: "local-test",
  VIDEO_HETZNER_SECRET_KEY: "local-test",
};

const { outputFiles } = await build({
  absWorkingDir: root, bundle: true, platform: "node", format: "cjs", write: false, outdir: "intro-test-bundle",
  entryPoints: {
    worker: "cloudflare/d1-worker/src/index.ts",
    import: "src/app/api/admin/import-users/route.ts",
    login: "src/app/api/access/login-status/route.ts",
    password: "src/app/api/access/confirm-password-change/route.ts",
  },
  define: {
    "process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID": JSON.stringify(project),
    "process.env.NEXT_PUBLIC_FIREBASE_API_KEY": JSON.stringify("local-test"),
    "process.env.NEXT_PUBLIC_ADMIN_EMAIL": JSON.stringify(adminEmail),
    "process.env.PASSWORD_CHANGE_SERVICE_URL": '""',
  },
  plugins: [{
    name: "response-adapter",
    setup(builder) {
      builder.onResolve({ filter: /^next\/server$/ }, () => ({ path: "response", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: "export const NextResponse = Response;",
      }));
    },
  }],
});

function moduleFor(name) {
  const module = { exports: {} };
  new Function("module", "exports", outputFiles.find((file) => file.path.endsWith(`\\${name}.js`) ||
    file.path.endsWith(`/${name}.js`)).text)(module, module.exports);
  return module.exports;
}

function encode(value) {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (typeof value === "number") return { integerValue: String(value) };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (value === null) return { nullValue: null };
  return { mapValue: { fields: fields(value) } };
}
const fields = (record) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, encode(value)]));
const audience = (...groupIds) => ({ mode: "restricted", roles: [], groupIds });

test("local Intro flow: CRM import, first login and password change, catalog, expiring blocks and repeat import", async (t) => {
  const worker = moduleFor("worker").default;
  const commands = {
    import: moduleFor("import").POST,
    login: moduleFor("login").POST,
    password: moduleFor("password").POST,
  };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = JSON.stringify({
    client_email: "fixture@intro.invalid", project_id: project, private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const previous = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = account;
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = previous;
  });
  const env = { ...workerEnv, FIREBASE_SERVICE_ACCOUNT_JSON: account };

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../cloudflare/d1-worker/migrations/0001_initial.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../cloudflare/d1-worker/migrations/0002_crm_import_jobs.sql", import.meta.url), "utf8"));
  let beforeD1Batch;
  env.DB = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async all() { return { results: db.prepare(sql).all(...this.values) }; },
        async first() { return db.prepare(sql).get(...this.values) ?? null; },
        async run() { return { meta: db.prepare(sql).run(...this.values) }; },
      };
    },
    async batch(statements) {
      await beforeD1Batch;
      for (const statement of statements) await statement.run();
    },
  };
  const key = "lessons/12345678-abcd-4321-8888-123456789abc.mp4";
  const officeGroup = "office_3432";
  const documents = new Map();
  const put = (path, record) => documents.set(`${database}/${path}`, { name: `${database}/${path}`, fields: fields(record) });
  const putCatalog = (collection, id, record) => {
    put(`${collection}/${id}`, record);
    db.prepare(`INSERT INTO ${collection} (id, data_json) VALUES (?, ?)`).run(id, JSON.stringify(record));
  };
  for (const group of ["cohort", "marketing", "directions", officeGroup]) {
    put(`trainingGroups/${group}`, { archived: false });
    db.prepare("INSERT INTO training_groups (id, archived, data_json) VALUES (?, 0, '{}')").run(group);
  }
  putCatalog("materials", "staff-material", { title: "Staff library", type: "file", url: "https://staff.invalid/library" });
  putCatalog("materials", "office-material", { title: "Office library", type: "file", url: "https://office.invalid/library", audience: audience(officeGroup) });
  putCatalog("materials", "handout", { title: "Assigned handout", type: "file", url: "https://fixture.invalid/handout", audience: audience("cohort") });
  const lessonCover = "https://fixture.invalid/video-cover.webp";
  putCatalog("materials", "marketing-video", { title: "Marketing lesson", type: "video", url: "hetzner:" + key, coverUrl: lessonCover, audience: audience("cohort") });
  putCatalog("tracks", "staff-track", { title: "Staff training", materialIds: ["staff-material"] });
  putCatalog("tracks", "course-handout", { title: "Course handout", materialIds: ["handout"], audience: audience("cohort") });
  putCatalog("tracks", "base", { title: "Base", materialIds: ["staff-material"] });
  putCatalog("tracks", "marketing", { title: "Marketing", materialIds: ["marketing-video"], audience: audience("cohort") });
  putCatalog("tracks", "directions", { title: "Directions", materialIds: ["office-material"] });
  put("programs/pilot", { published: true, title: "Intro pilot", audience: audience("cohort"), blocks: [
    { trackId: "base", audience: audience("cohort") },
    { trackId: "marketing", audience: audience("marketing") },
    { trackId: "directions", audience: audience("directions") },
  ] });

  const accounts = new Map([["test-admin", { localId: "test-admin", email: adminEmail }]]);
  const sessions = new Map([["admin-token", "test-admin"]]);
  let sessionCount = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const reply = (data, status = 200) => Response.json(data, { status });
    if (url.href === "https://oauth2.googleapis.com/token") return reply({ access_token: "service-fixture" });
    if (url.origin === "https://identitytoolkit.googleapis.com") {
      if (url.pathname === "/v1/accounts:lookup") {
        const user = accounts.get(sessions.get(body.idToken));
        return reply({ users: user ? [{ localId: user.localId, email: user.email, disabled: user.disabled }] : [] });
      }
      if (url.pathname === "/v1/accounts:signInWithPassword") {
        const user = [...accounts.values()].find((item) =>
          item.email === body.email && item.password === body.password && !item.disabled);
        if (!user) return reply({}, 400);
        const idToken = `fixture-session-${++sessionCount}`;
        sessions.set(idToken, user.localId);
        return reply({ idToken, localId: user.localId });
      }
      const prefix = `/v1/projects/${project}/accounts`;
      if (url.pathname === prefix + ":lookup") return reply({ users: [...accounts.values()].filter((user) =>
        body.localId?.includes(user.localId) || body.email?.includes(user.email)) });
      if (url.pathname === prefix) {
        assert.ok(!accounts.has(body.localId));
        accounts.set(body.localId, body);
        return reply({ localId: body.localId });
      }
      if (url.pathname === prefix + ":update") {
        assert.ok(accounts.has(body.localId));
        if (typeof body.disableUser === "boolean") accounts.get(body.localId).disabled = body.disableUser;
        Object.assign(accounts.get(body.localId), body);
        return reply({ localId: body.localId });
      }
    }
    assert.equal(url.origin, "https://firestore.googleapis.com", "no external network in this fixture");
    const path = decodeURIComponent(url.pathname.slice(4));
    assert.ok(path.startsWith(database));
    if (path === database + ":runQuery") {
      const filter = body.structuredQuery.where.fieldFilter;
      const values = filter.value.arrayValue.values.map((value) => value.stringValue);
      return reply([...documents.values()].filter(({ name, fields }) =>
        name.startsWith(database + "/accessUsers/") && values.includes(fields[filter.fieldPath]?.stringValue))
        .map((document) => ({ document })));
    }
    if (path === database + ":batchGet") {
      const rows = body.documents.map((name) => {
        const found = documents.get(name);
        if (!found) return { missing: name };
        const selected = body.mask?.fieldPaths;
        return { found: selected ? { ...found, fields: Object.fromEntries(
          Object.entries(found.fields).filter(([field]) => selected.includes(field))) } : found };
      }).reverse();
      return new Response(rows.map((row) => JSON.stringify(row)).join("\n"));
    }
    if (path === database + ":commit") {
      for (const { update, updateMask } of body.writes) {
        assert.ok(update.name.startsWith(database + "/"));
        const previous = documents.get(update.name)?.fields ?? {};
        documents.set(update.name, {
          name: update.name,
          fields: { ...previous, ...Object.fromEntries(updateMask.fieldPaths.map((field) => [field, update.fields[field]])) },
        });
      }
      return reply({});
    }
    if (path === database + "/learningProgress" && init?.method === "POST") {
      const name = `${path}/${url.searchParams.get("documentId")}`;
      if (documents.has(name)) return reply({ error: { status: "ALREADY_EXISTS" } }, 409);
      const document = { name, fields: body.fields };
      documents.set(name, document);
      return reply(document);
    }
    if (path === database + "/programs") return reply({ documents: [...documents.values()].filter(({ name }) =>
      name.startsWith(database + "/programs/")) });
    return reply(documents.get(path) ?? {}, documents.has(path) ? 200 : 404);
  });

  function request(path, token, body) {
    return new Request(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const temporary = "FixtureStart123";
  const personal = "FixturePersonal456";
  const uid = "intro-qa-17";
  const imported = {
    crmId: uid, login: "qa.intro@intro.invalid", displayName: "Learner Fixture",
    active: true, crmUserTypes: ["Intro", "Менеджер"], officeIds: ["42"],
  };
  const importUser = (record = imported) => commands.import(request("/api/admin/import-users", "", {
    idToken: "admin-token", temporaryPassword: temporary, users: [record],
  }));
  const profile = () => documents.get(database + "/accessUsers/" + uid).fields;
  const signIn = (password) => fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-test", {
    method: "POST", body: JSON.stringify({ email: accounts.get(uid).email, password }),
  });

  assert.equal((await importUser()).status, 200);
  assert.equal(profile().trainingRole.stringValue, "EXTERNAL");
  assert.equal(profile().crmStudent.booleanValue, true);
  assert.equal(profile().passwordResetRequested.booleanValue, true);
  const token = (await (await signIn(temporary)).json()).idToken;
  assert.ok(token);

  const catalog = () => worker.fetch(request("/v1/catalog", token), env);
  const program = (action, details = {}, ctx) => worker.fetch(request("/v1/programs", token, { action, programId: "pilot", ...details }), env, ctx);
  assert.equal((await catalog()).status, 403);
  assert.equal((await program("list")).status, 403);
  const gate = await commands.login(request("/api/access/login-status", token, {}));
  assert.deepEqual(await gate.json(), { status: "active" });
  const change = await commands.password(request("/api/access/confirm-password-change", token,
    { currentPassword: temporary, password: personal }));
  assert.equal(change.status, 200);
  assert.equal(profile().passwordResetRequested.booleanValue, false);
  assert.equal((await signIn(temporary)).status, 400);
  assert.equal((await signIn(personal)).status, 200);

  assert.deepEqual(await (await catalog()).json(), { materials: [], tracks: [] });
  assert.deepEqual((await (await program("list")).json()).programs, []);
  profile().groupIds = encode(["cohort", "marketing"]);
  const assigned = await (await catalog()).json();
  assert.deepEqual(assigned.materials.map(({ id }) => id), ["handout"]);
  assert.deepEqual(assigned.tracks.map(({ id }) => id), ["course-handout"]);
  const oldVideo = () => worker.fetch(request("/v1/video-playback", token, { materialId: "marketing-video" }), env);
  assert.equal((await oldVideo()).status, 403);
  assert.deepEqual((await (await program("overview")).json()).blocks.map(({ available }) => available), [false, false, false]);
  const now = Date.now();
  put(`programAccess/${uid}/programs/pilot`, { grants: [
    { programId: "pilot", trackId: "base", expiresAtMs: now - 1 },
    { programId: "pilot", trackId: "marketing", expiresAtMs: now + 120_000 },
    { programId: "pilot", trackId: "directions", expiresAtMs: now + 120_000 },
  ] });
  const overview = await (await program("overview")).text();
  assert.deepEqual(JSON.parse(overview).blocks.map(({ available }) => available), [false, true, false]);
  assert.doesNotMatch(overview, /https?:|hetzner:|marketing-video/);
  assert.equal((await program("open", { trackId: "base" })).status, 403);
  assert.equal((await program("open", { trackId: "directions" })).status, 403);
  const marketing = { trackId: "marketing", materialId: "marketing-video" };
  const loadBlock = () => program("open", { trackId: "marketing" });
  assert.equal((await (await loadBlock()).json()).lessons[0].completed, false);
  assert.equal((await program("complete", { trackId: "base", materialId: "staff-material" })).status, 403);
  assert.equal((await program("complete", { ...marketing, materialId: "staff-material" })).status, 403);
  assert.equal((await program("complete", { trackId: "directions", materialId: "office-material" })).status, 403);
  const complete = () => program("complete", marketing);
  const progress = () => db.prepare("SELECT completed_at FROM learning_progress WHERE user_id = ? AND material_id = ?")
    .get(uid, "marketing-video");
  const background = [];
  const gateD1 = Promise.withResolvers();
  beforeD1Batch = gateD1.promise;
  try {
    const response = await program("complete", marketing, { waitUntil: (task) => background.push(task) });
    assert.deepEqual(await response.json(), { materialId: "marketing-video", completed: true });
    assert.equal(progress(), undefined);
    assert.equal((await (await loadBlock()).json()).lessons[0].completed, true);
    assert.equal(background.length, 1);
  } finally {
    gateD1.resolve();
    await Promise.all(background);
  }
  const saved = progress();
  assert.ok(saved?.completed_at);
  assert.equal((await complete()).status, 200);
  assert.deepEqual(progress(), saved);
  assert.equal((await (await loadBlock()).json()).lessons[0].completed, true);
  const lesson = await program("lesson", { trackId: "marketing", materialId: "marketing-video" });
  assert.equal(lesson.status, 200);
  const playable = await lesson.json();
  assert.equal(playable.coverUrl, lessonCover);
  const signed = new URL(playable.url);
  assert.equal(signed.pathname, "/" + key);
  assert.ok(Number(signed.searchParams.get("X-Amz-Expires")) <= 120);
  assert.equal((await oldVideo()).status, 403);
  assert.equal((await importUser()).status, 200);
  assert.equal(accounts.size, 2);
  assert.equal(accounts.get(uid).password, personal);
  assert.deepEqual(profile().groupIds, encode(["cohort", "marketing"]));
  assert.equal((await program("open", { trackId: "marketing" })).status, 200);

  putCatalog("materials", "gold", { title: "Gold standard", type: "file", url: "https://paid.invalid/gold", audience: audience("premium", "business") });
  put("tracks/base", { title: "Base", materialIds: ["staff-material", "gold"] });
  for (const tier of ["standard", "premium", "business"]) put(`trainingGroups/${tier}`, { archived: false });
  put("programs/pilot", {
    published: true, title: "Travel course", audience: audience("standard", "premium", "business"), blocks: [
      { trackId: "base", audience: audience("standard", "premium", "business"), accessMode: "audience", restrictedMaterialIds: ["gold"] },
      { trackId: "directions", audience: audience("premium", "business"), accessMode: "audience" },
      { trackId: "marketing", audience: audience("business"), accessMode: "audience" },
    ],
  });
  put(`programAccess/${uid}/programs/pilot`, { grants: [] });
  const gold = { trackId: "base", materialId: "gold" };
  for (const [tier, available] of [
    ["standard", [true, false, false]],
    ["premium", [true, true, false]],
    ["business", [true, true, true]],
  ]) {
    profile().groupIds = encode([tier]);
    const current = await (await program("overview")).text();
    const blocks = JSON.parse(current).blocks;
    assert.deepEqual(blocks.map((block) => block.available), available, tier);
    assert.deepEqual(blocks.map((block) => block.title), ["Base", "Directions", "Marketing"]);
    assert.deepEqual(blocks[2].lessons, [{ title: "Marketing lesson" }]);
    assert.doesNotMatch(current, /https?:|hetzner:|marketing-video/);
    const hasGold = tier !== "standard";
    assert.deepEqual((await (await program("open", { trackId: "base" })).json()).lessons.map(({ id }) => id),
      hasGold ? ["staff-material", "gold"] : ["staff-material"]);
    assert.equal((await program("lesson", { trackId: "base", materialId: "staff-material" })).status, 200);
    assert.equal((await program("lesson", gold)).status, hasGold ? 200 : 403);
    assert.equal((await program("complete", gold)).status, hasGold ? 200 : 403);
    for (const action of ["open", "lesson", "complete"]) {
      assert.equal((await program(action, marketing)).status, tier === "business" ? 200 : 403);
    }
    assert.equal((await oldVideo()).status, 403);
  }
  put(`programAccess/${uid}/programs/pilot`, { grants: [{ programId: "pilot", trackId: "base", expiresAtMs: now - 1 }] });
  assert.deepEqual((await (await program("overview")).json()).blocks.map(({ available }) => available), [false, true, true]);
  assert.equal((await importUser({ ...imported, active: false, isBlocked: true })).status, 200);
  assert.equal(profile().archived.booleanValue, true);
  assert.equal((await signIn(personal)).status, 400);
  assert.equal((await catalog()).status, 401);
  assert.equal((await program("lesson", { trackId: "marketing", materialId: "marketing-video" })).status, 401);

  const jobs = [];
  env.CRM_IMPORT_JOB_KEY = randomBytes(32).toString("base64");
  env.CRM_IMPORT_FIREBASE_SERVICE_ACCOUNT_JSON = account;
  env.CRM_IMPORT_QUEUE = { async send(message) { jobs.push(message); } };
  const servicePath = "/admin/crm-import-jobs";
  const jobId = randomUUID();
  const backgroundUsers = [imported, { crmId: "job-new-user", login: "qa.background@intro.invalid", displayName: "Background fixture",
    active: true, crmUserTypes: ["Intro"] }];
  const start = { action: "start", id: jobId, temporaryPassword: "FixtureQueue987", users: backgroundUsers };
  assert.equal((await worker.fetch(request(servicePath, "", start), env)).status, 403);
  assert.equal((await worker.fetch(request(servicePath, "admin-token", start), env)).status, 202);
  assert.equal(accounts.has("job-new-user"), false);
  const message = { body: jobs.shift(), acked: false, ack() { this.acked = true; }, retry() { assert.fail("Unexpected retry"); } };
  await worker.queue({ messages: [message] }, env);
  assert.equal(message.acked, true);
  assert.equal(accounts.get(uid).password, personal);
  assert.equal(accounts.get("job-new-user").password, "FixtureQueue987");
  assert.ok(progress());
  await worker.queue({ messages: [message] }, env);
  const status = await worker.fetch(request(servicePath, "admin-token", { action: "status" }), env);
  const { job } = await status.json();
  assert.equal(job.status, "completed");
  assert.equal(job.processed, 2);
  assert.equal(job.result.created, 1);
  assert.equal(job.result.updated, 1);
});

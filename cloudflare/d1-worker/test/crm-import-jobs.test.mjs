import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL("../src/crm-import-jobs.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", write: false });
const publication = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(publication, publication.exports);
const { crmImportJobs, processCrmImportMessage, decryptCrmInput, expireCrmJobs } = publication.exports;

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../migrations/0002_crm_import_jobs.sql", import.meta.url), "utf8"));
  const pending = [];
  const env = { CRM_IMPORT_JOB_KEY: randomBytes(32).toString("base64"), CRM_IMPORT_QUEUE: { async send(message) { pending.push(message); } },
    DB: { prepare(query) { return { bind(...args) { return {
      async first() { return sql.prepare(query).get(...args) ?? null; },
      async run() { return { meta: { changes: sql.prepare(query).run(...args).changes } }; }
    }; } }; } } };
  const id = randomUUID();
  const users = Array.from({ length: 7 }, (_, i) => ({ crmId: `${i + 1}`, login: `member-${i}`, displayName: `Member ${i}`, active: true }));
  const password = "temporary-demo-123";
  const call = (input, actor = "owner") => crmImportJobs(new Request("https://api.example.invalid/admin/crm-import-jobs", {
    method: "POST", body: JSON.stringify(input)
  }), env, actor, {});
  const row = () => sql.prepare("SELECT * FROM crm_import_jobs WHERE id=?").get(id);
  const start = () => call({ action: "start", id, users, temporaryPassword: password });
  return { sql, env, pending, call, row, start, id, users, password };
}

test("a closed client is not needed, transient failures retry from the saved position, and data is purged at completion", async (t) => {
  const f = fixture(t);
  assert.equal((await f.start()).status, 202);
  assert.deepEqual(f.pending, [{ jobId: f.id }]);
  assert.ok(!f.row().encrypted_input.includes(f.password));
  await assert.rejects(decryptCrmInput(f.env.CRM_IMPORT_JOB_KEY, f.id, "different-actor", f.row().encrypted_input));
  const imported = [];
  let fail = true;
  const deps = { canContinue: async () => true, syncGroups: async () => {}, async importBatch({ users, temporaryPassword }) {
    assert.equal(temporaryPassword, f.password);
    if (fail) { fail = false; return { status: 503, data: {} }; }
    imported.push(...users.map(({ login }) => login));
    return { status: 200, data: { imported: users.length, created: users.length } };
  } };
  const delivery = f.pending.shift();
  assert.equal(await processCrmImportMessage(f.env, delivery, deps), "retry");
  assert.equal(f.row().processed, 0);
  assert.equal(await processCrmImportMessage(f.env, delivery, deps), "ack");
  assert.equal(f.row().processed, 4);
  assert.equal(await processCrmImportMessage(f.env, f.pending.shift(), deps), "ack");
  assert.equal(await processCrmImportMessage(f.env, delivery, deps), "ack");
  assert.deepEqual(imported, f.users.map(({ login }) => login));
  assert.equal(f.row().encrypted_input, null);
  assert.deepEqual((await (await f.call({ action: "status" })).json()).job.result, { created: 7, imported: 7, conflicts: 0 });
});

test("foreign actors cannot read or resume a job; another import cannot take its place", async (t) => {
  const f = fixture(t);
  await f.start();
  assert.equal((await (await f.call({ action: "status" }, "other-admin")).json()).job, null);
  assert.equal((await f.call({ action: "resume", id: f.id }, "other-admin")).status, 404);
  assert.equal((await f.call({ action: "start", id: randomUUID(), users: f.users, temporaryPassword: f.password })).status, 409);
  await f.start();
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS total FROM crm_import_jobs").get().total, 1);
});

test("persistent failures pause, resume retries the same batch, and stale payloads expire", async (t) => {
  const f = fixture(t);
  await f.start();
  const delivery = f.pending.shift();
  const deps = { canContinue: async () => true, syncGroups: async () => {}, importBatch: async () => ({ status: 503, data: {} }) };
  for (let i = 0; i < 3; i++) assert.equal(await processCrmImportMessage(f.env, delivery, deps), "retry");
  assert.equal(await processCrmImportMessage(f.env, delivery, deps), "ack");
  assert.equal(f.row().status, "paused");
  assert.equal(f.row().processed, 0);
  assert.equal((await f.call({ action: "resume", id: f.id })).status, 202);
  assert.equal(f.row().status, "queued");
  assert.equal(f.row().attempts, 0);
  await expireCrmJobs(f.env, Date.now() + 25 * 60 * 60 * 1000);
  assert.equal(f.row().status, "expired");
  assert.equal(f.row().encrypted_input, null);
});

test("revoking the initiating administrator cancels further processing without retaining the file", async (t) => {
  const f = fixture(t);
  await f.start();
  const delivery = f.pending.shift();
  const deps = { canContinue: async () => false, syncGroups: async () => {}, importBatch: async () => assert.fail("permission revoked") };
  assert.equal(await processCrmImportMessage(f.env, delivery, deps), "ack");
  assert.equal(f.row().status, "expired");
  assert.equal(f.row().encrypted_input, null);
});

test("a second delivery cannot process the row while the first delivery owns its lease", async (t) => {
  const f = fixture(t);
  await f.start();
  const delivery = f.pending.shift();
  const acquired = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const deps = { canContinue: async () => true, syncGroups: async () => {}, async importBatch({ users }) {
    calls++;
    acquired.resolve();
    await release.promise;
    return { status: 200, data: { imported: users.length } };
  } };
  const run = processCrmImportMessage(f.env, delivery, deps);
  await acquired.promise;
  try {
    assert.equal(await processCrmImportMessage(f.env, delivery, deps), "wait");
    assert.equal(calls, 1);
  } finally { release.resolve(); }
  assert.equal(await run, "ack");
  assert.equal(f.row().processed, 4);
});

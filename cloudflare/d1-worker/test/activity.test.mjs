import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { build } = createRequire(import.meta.url)("esbuild");
const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL("../src/activity.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", write: false });
const mod = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(mod, mod.exports);
const { readActivity, recordMaterialOpen } = mod.exports;

test("reports dated material opens and stored completions with Kazakhstan date and track boundaries", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const migrate = (file) => sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  migrate("0001_initial.sql");
  sqlite.exec(`INSERT INTO tracks (id, material_ids_json, data_json) VALUES
    ('track-a', '["m1","m1","m2"]', '{}'), ('track-b', '["m1","m3"]', '{}');
    INSERT INTO access_users (id, login, display_name, data_json) VALUES ('reader', 'private@example.invalid', 'Reader', '{}');
    INSERT INTO materials (id, title, data_json) VALUES ('m1', 'First lesson', '{}');
    INSERT INTO learning_progress (id, user_id, material_id, completed_at, data_json) VALUES
    ('p0', 'old', 'm1', '2025-12-09T18:59:59.999Z', '{}'),
    ('p1', 'reader', 'm1', '2025-12-09T19:00:00Z', '{}'),
    ('p2', 'completer', 'm2', '2025-12-10T18:59:59.999Z', '{}'),
    ('p3', 'outside', 'm3', '2025-12-10T18:00:00Z', '{}'),
    ('p4', 'next', 'm2', '2025-12-10T19:00:00.000Z', '{}');`);
  migrate("0003_learner_activity.sql");
  const db = { prepare: (sql) => ({ bind: (...params) => ({
    first: async () => sqlite.prepare(sql).get(...params), run: async () => sqlite.prepare(sql).run(...params),
    all: async () => ({ results: sqlite.prepare(sql).all(...params).map((row) => ({ ...row })) })
  }) }) };
  const open = (uid, material, iso) => recordMaterialOpen(db, uid, material, Date.parse(iso));
  await open("reader", "m1", "2025-12-09T19:00:00Z");
  await open("reader", "m1", "2025-12-10T18:59:59Z");
  await open("reader", "m1", "2025-12-10T19:00:00Z");
  await open("viewer", "m2", "2025-12-10T00:00:00Z");
  await open("outside", "m3", "2025-12-10T01:00:00Z");
  const period = { from: "2025-12-10", to: "2025-12-10" };
  const check = async (params, expected) => {
    const { status, body } = await readActivity(db, params);
    assert.equal(status, 200);
    assert.deepEqual({ ...body }, expected);
  };
  await check(period, { views: 3, completed: 3, active: 4 });
  await check({ ...period, trackId: "track-a" }, { views: 2, completed: 2, active: 3 });
  await check({ ...period, trackId: "track-b" }, { views: 2, completed: 2, active: 2 });
  await check({ from: "2025-12-09", to: "2025-12-09" }, { views: 0, completed: 1, active: 1 });
  await check({ ...period, to: "2025-12-11", trackId: "track-a" }, { views: 3, completed: 3, active: 4 });
  const details = { ...period, trackId: "track-a" };
  const reader = { id: "reader", name: "Reader", views: 1, completed: 1 };
  const completer = { id: "completer", name: "Имя не указано", views: 0, completed: 1 };
  const viewer = { id: "viewer", name: "Имя не указано", views: 1, completed: 0 };
  await check({ ...details, metric: "active" }, { rows: [reader, completer, viewer], hasMore: false });
  await check({ ...details, metric: "views" }, { rows: [reader, viewer], hasMore: false });
  await check({ ...details, metric: "completed" }, { rows: [reader, completer], hasMore: false });
  await check({ ...details, metric: "active", userId: "reader" }, {
    rows: [{ id: "m1", title: "First lesson", views: 1, completedAt: "2025-12-09T19:00:00Z" }], hasMore: false
  });
  await check({ ...details, metric: "active", userId: "outside" }, { rows: [], hasMore: false });
  for (let i = 0; i < 24; i++) await open(`another-${i}`, "m1", "2025-12-09T19:00:00Z");
  const firstPage = (await readActivity(db, { ...details, metric: "active" })).body;
  const secondPage = (await readActivity(db, { ...details, metric: "active", page: 1 })).body;
  assert.equal(firstPage.rows.length, 25);
  assert.equal(firstPage.hasMore, true);
  assert.equal(secondPage.hasMore, false);
  assert.equal(new Set([...firstPage.rows, ...secondPage.rows].map((row) => row.id)).size, 27);
});

test("rejects invalid dates and track filters before querying storage", async () => {
  const db = { prepare: () => assert.fail("Invalid reports must not query D1") };
  for (const input of [null, { from: "2025-02-30", to: "2025-03-01" },
    { from: "2025-03-01", to: "2025-02-28" }, { from: "2023-01-01", to: "2025-03-01" },
    { from: "2099-01-01", to: "2099-01-01" }, { from: "2025-03-01", to: "2025-03-01", trackId: "p/q" },
    { from: "2025-03-01", to: "2025-03-01", metric: "all" }, { from: "2025-03-01", to: "2025-03-01", page: -1 },
    { from: "2025-03-01", to: "2025-03-01", userId: "profile" }]) {
    assert.equal((await readActivity(db, input)).status, 400);
  }
});

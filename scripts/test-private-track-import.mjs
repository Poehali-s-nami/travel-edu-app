import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { jsx, jsxs } from "react/jsx-runtime";

function load(path, dependencies = {}) {
  const input = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", outputText)((key) => dependencies[key], mod, mod.exports);
  return mod.exports;
}

const video = load("../src/lib/video-reference.ts");
const planner = load("../src/lib/private-track-import.ts", { "./video-reference": video });
const { ADMIN_ONLY, parsePrivateTrackImport, planPrivateTrackImport } = planner;
const existing = { id: "existing", title: "Existing", audience: ADMIN_ONLY, hiddenFromLibrary: true };
const fresh = { title: "New video", reference: "hetzner:lessons/12345678-abcd-4321-8888-123456789abc.mp4", duration: 4 };
const track = { materialIds: [existing.id], audience: ADMIN_ONLY };
const parse = (...rows) => parsePrivateTrackImport(JSON.stringify({ trackId: "draft", materials: rows }), "draft");

test("new and reused cards follow package order, with stable IDs and a repeatable import", () => {
  const rows = parse(fresh, { materialId: existing.id, title: existing.title });
  assert.deepEqual(planPrivateTrackImport(track, [existing], rows).map(({ action }) => action), ["create", "reuse"]);
  assert.equal(rows[0].id, parse(fresh)[0].id);
  const stored = { ...existing, id: rows[0].id, title: fresh.title, type: "video", url: fresh.reference };
  assert.deepEqual(planPrivateTrackImport({ ...track, materialIds: rows.map((r) => r.id) }, [existing, stored], rows)
    .map(({ action }) => action), ["reuse", "reuse"]);
});

test("rejects public tracks, existing public cards, omissions and catalog collisions", () => {
  const rows = parse(fresh, { materialId: existing.id, title: existing.title });
  assert.throws(() => planPrivateTrackImport({ ...track, audience: { ...ADMIN_ONLY, groupIds: ["all"] } }, [existing], rows), /без назначенных/);
  assert.throws(() => planPrivateTrackImport(track, [], parse(fresh)), /все текущие/);
  assert.throws(() => planPrivateTrackImport(track, [{ ...existing, hiddenFromLibrary: false }], rows), /не скрыта/);
  assert.throws(() => planPrivateTrackImport(track, [existing, { id: "different", title: "NEW   VIDEO!" }], rows), /совпадает/);
  assert.throws(() => planPrivateTrackImport(track, [existing, { id: "different", title: "Other", url: fresh.reference }], rows), /совпадает/);
});

test("rejects external URLs, duplicate rows and incomplete metadata", () => {
  assert.throws(() => parse(fresh, { ...fresh, title: "Other" }), /дубликат/);
  assert.throws(() => parse({ ...fresh, reference: "https://example.com/movie.mp4" }), /ссылку/);
  assert.throws(() => parse({ ...fresh, duration: 0 }), /длительность/);
  assert.throws(() => parsePrivateTrackImport(JSON.stringify({ trackId: "draft", materials: [fresh] }), "other"), /другого трека/);
});

test("allows retaining previously attached handouts without changing existing access", () => {
  const handout = { ...existing, type: "file", audience: { mode: "everyone" }, hiddenFromLibrary: false };
  const rows = parse({ materialId: handout.id, title: handout.title, retainExistingAccess: true });
  assert.equal(planPrivateTrackImport(track, [handout], rows)[0].action, "reuse");
  assert.throws(() => planPrivateTrackImport({ ...track, materialIds: [] }, [handout], rows), /не скрыта/);
  assert.throws(() => planPrivateTrackImport(track, [{ ...handout, type: "video" }], rows), /не скрыта/);
});

test("retains a previously attached hidden private video, but does not accept an unrelated or public video", () => {
  const pilot = { ...existing, type: "video", url: fresh.reference, audience: { mode: "restricted", roles: [], groupIds: ["pilot"] } };
  const rows = parse({ materialId: pilot.id, title: pilot.title, retainExistingAccess: true });
  assert.equal(planPrivateTrackImport(track, [pilot], rows)[0].action, "reuse");
  assert.throws(() => planPrivateTrackImport({ ...track, materialIds: [] }, [pilot], rows), /не скрыта/);
  assert.throws(() => planPrivateTrackImport(track, [{ ...pilot, hiddenFromLibrary: false }], rows), /не скрыта/);
  assert.throws(() => planPrivateTrackImport(track, [{ ...pilot, url: "https://example.com/movie.mp4" }], rows), /не скрыта/);
  assert.throws(() => planPrivateTrackImport(track, [{ ...pilot, archived: true }], rows), /не скрыта/);
});

test("transaction connects a five-item package, stays hidden, and a recheck writes nothing", async () => {
  const selectedTrack = { id: "marketing-draft", title: "Marketing" };
  const packageText = JSON.stringify({ trackId: selectedTrack.id, materials: [
    fresh,
    { ...fresh, title: "Video 2", reference: fresh.reference.replace("12345678", "92345678") },
    { title: "Existing handout", materialId: "existing-handout" },
    { title: "Existing video", materialId: "existing-video" },
    { ...fresh, title: "Video 5", reference: fresh.reference.replace("12345678", "82345678") },
  ] });
  const rows = parsePrivateTrackImport(packageText, selectedTrack.id);
  const catalog = new Map([
    ["tracks/" + selectedTrack.id, { ...track, title: selectedTrack.title, materialIds: rows.filter((row) => row.kind === "existing").map((row) => row.id) }],
    ["catalogMeta/current", { revision: "start" }],
    ...rows.filter((row) => row.kind === "existing").map((row) => ["materials/" + row.id, { ...existing, ...row }]),
  ]);
  const snapshot = (path) => {
    const value = catalog.get(path);
    return { id: path.split("/").at(-1), exists: () => Boolean(value), data: () => value };
  };
  let writes = 0;
  let changeDuringValidation = false;
  const { readPlan, savePlan } = load("../src/components/PrivateTrackImport.tsx", {
    "react/jsx-runtime": { jsx, jsxs },
    "@/lib/private-track-import": planner,
    "@/lib/d1-admin-sync": {},
    "@/lib/video-client": {
      videoRequest: async (_path, { references }) => {
        if (changeDuringValidation) catalog.set("catalogMeta/current", { revision: "concurrent-change" });
        return { verified: references.length };
      }
    },
    "firebase/firestore": {
      collection: (_db, name) => name, doc: (_db, ...path) => path.join("/"),
      getDocFromServer: async (path) => snapshot(path),
      getDocsFromServer: async (name) => ({ docs: [...catalog.keys()].filter((path) => path.startsWith(name + "/")).map(snapshot) }),
      serverTimestamp: () => "timestamp",
      runTransaction: async (_db, work) => {
        const update = [];
        await work({
          get: async (path) => snapshot(path),
          set: (path, data) => update.push([path, data]),
          update: (path, changes) => update.push([path, { ...catalog.get(path), ...changes }]),
        });
        for (const [path, data] of update) catalog.set(path, data);
        writes += update.length;
      }
    }
  });
  const first = (await readPlan({}, selectedTrack, rows)).plan;
  assert.deepEqual(first.map(({ action }) => action), ["create", "create", "reuse", "reuse", "create"]);
  changeDuringValidation = true;
  await assert.rejects(savePlan({}, selectedTrack, first), /Каталог изменился/);
  assert.equal(writes, 0);
  changeDuringValidation = false;
  await savePlan({}, selectedTrack, first);
  assert.equal(writes, 5);
  assert.deepEqual(catalog.get("tracks/" + selectedTrack.id).materialIds, rows.map((row) => row.id));
  for (const row of rows.filter((entry) => entry.kind === "video")) {
    const material = catalog.get("materials/" + row.id);
    assert.equal(material.hiddenFromLibrary, true);
    assert.deepEqual(material.audience, ADMIN_ONLY);
    assert.equal(material.url, row.reference);
  }
  const retry = (await readPlan({}, selectedTrack, rows)).plan;
  await savePlan({}, selectedTrack, retry);
  assert.equal(writes, 5);
});

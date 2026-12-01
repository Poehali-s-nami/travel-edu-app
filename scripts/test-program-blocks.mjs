import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(name, imports = {}) {
  const source = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)((id) => {
    if (!(id in imports)) throw new Error(`Unexpected import: ${id}`);
    return imports[id];
  }, module, module.exports);
  return module.exports;
}

const expiry = load("access-expiry");
const audience = load("content-access", { "./training-groups": load("training-groups") });
const { programBlockDeadline, programBlockTeaser } = load("program-blocks", {
  "./access-expiry": expiry, "./content-access": audience,
});

const restricted = (groupIds) => ({ mode: "restricted", roles: [], groupIds });
const program = { id: "program", audience: restricted(["all-learners"]) };
const basics = { trackId: "basics", audience: restricted(["all-learners"]) };
const marketing = { trackId: "marketing", audience: restricted(["marketing-tariff"]) };
const active = new Set(["all-learners", "marketing-tariff"]);
const learner = {
  trainingRole: "EXTERNAL", crmStudent: true, groupIds: [...active],
  programBlockGrants: [
    { programId: "program", trackId: "basics", expiresAtMs: 2_000 },
    { programId: "program", trackId: "marketing", expiresAtMs: 3_000 },
  ],
};

test("block expiry is independent and buying another track does not require completing basics", () => {
  assert.equal(programBlockDeadline(program, basics, learner, active, 1_000), 2_000);
  assert.equal(programBlockDeadline(program, basics, learner, active, 2_000), null);
  assert.equal(programBlockDeadline(program, marketing, learner, active, 2_000), 3_000);
  assert.equal(programBlockDeadline(program, marketing, learner, active, 3_000), null);
});

test("block grants cannot substitute for membership, parent visibility or another program grant", () => {
  assert.equal(programBlockDeadline(program, marketing, learner, new Set(["all-learners"]), 1_000), null);
  assert.equal(programBlockDeadline({ ...program, id: "other" }, marketing, learner, active, 1_000), null);
  assert.equal(programBlockDeadline({ ...program, archived: true }, marketing, learner, active, 1_000), null);
  assert.equal(programBlockDeadline(program, marketing, { ...learner, accessExpiresAtMs: 2_500 }, active, 1_000), 2_500);
});

test("locked preview has ordered lesson titles but no video files, links or tests", () => {
  const track = {
    id: "marketing", title: "Marketing", description: "Overview", coverUrl: "/cover.png",
    materialIds: ["second", "archived", "first"], testUrl: "private-exam", infoBlocks: [{ text: "private notes" }],
  };
  const materials = new Map([
    ["first", { title: "First", url: "private-link" }],
    ["second", { title: "Second", url: "private-video" }],
    ["archived", { title: "Archived lesson", archived: true }],
  ]);
  assert.deepEqual(programBlockTeaser(track, materials, false), {
    trackId: "marketing", title: "Marketing", description: "Overview", coverUrl: "/cover.png",
    available: false, lessons: [{ title: "Second" }, { title: "First" }],
  });
});

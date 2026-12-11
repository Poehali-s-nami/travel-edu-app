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
const { programDescriptionSections, programExcerpt } = load("program-description");
const { contentLink, readProgramLink } = load("content-link");

test("shared URLs retain IDs and context without including the source or session parameters", () => {
  const origin = "https://hub.example.invalid/?other=temporary";
  const target = { programId: "program-1", trackId: "block+1", lessonId: "lesson-9" };
  const link = new URL(contentLink(origin, target));
  assert.equal(link.searchParams.get("section"), "programs");
  assert.deepEqual(readProgramLink(link.searchParams), target);
  assert.equal(link.searchParams.has("other"), false);
  assert.equal(contentLink(origin, { track: "track+1" }), "https://hub.example.invalid/?track=track%2B1");
  assert.equal(contentLink(origin, { material: "lesson-9" }), "https://hub.example.invalid/?material=lesson-9");
  assert.equal(readProgramLink(new URLSearchParams("program=p&lesson=x")), null);
  assert.equal(readProgramLink(new URLSearchParams("program=p%2Fx")), null);
});

test("program previews keep the introduction and the expanded description preserves the outline", () => {
  const description = " Intro to the program.\r\n\r\nThree topics:\r\n1. Start here.\r\n2. Practical work.\r\n\r\nFinal handouts. ";
  assert.equal(programExcerpt(description, 160), "Intro to the program.");
  assert.deepEqual(programDescriptionSections(description), [
    { kind: "paragraph", text: "Intro to the program." },
    { kind: "paragraph", text: "Three topics:" },
    { kind: "list", items: ["Start here.", "Practical work."] },
    { kind: "paragraph", text: "Final handouts." },
  ]);
  assert.equal(programExcerpt("A good start with several words.", 15), "A good start…");
  assert.equal(programExcerpt("", 160), "");
});
const { addProgramBlock, moveProgramBlock, programBlockDeadline, programBlockTeaser, setProgramBlockGrant } = load("program-blocks", {
  "./access-expiry": expiry, "./content-access": audience,
});

const restricted = (groupIds) => ({ mode: "restricted", roles: [], groupIds });
const program = { id: "program", audience: restricted(["all-learners"]) };
const basics = { trackId: "basics", audience: restricted(["all-learners"]) };
const marketing = { trackId: "marketing", audience: restricted(["marketing-tariff"]) };
const active = new Set(["all-learners", "marketing-tariff"]);
const learner = {
  trainingRole: "EXTERNAL", accessExpiresAtMs: 5_000, groupIds: [...active],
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

test("editor remembers audience when applying order, and does not add duplicate tracks", () => {
  const blocks = [basics, marketing];
  assert.equal(addProgramBlock(blocks, basics.trackId), blocks);
  assert.deepEqual(moveProgramBlock(blocks, 1, 0), [marketing, basics]);
  assert.deepEqual(addProgramBlock(blocks, "directions")[2], { trackId: "directions", audience: restricted([]) });
});

test("changing one grant leaves all other program and block dates intact", () => {
  const original = [...learner.programBlockGrants, { programId: "another", trackId: "basics", expiresAtMs: 4_000 }];
  const changed = setProgramBlockGrant(original, "program", "basics", 3_500);
  assert.equal(changed.find((grant) => grant.programId === "program" && grant.trackId === "basics").expiresAtMs, 3_500);
  assert.deepEqual(setProgramBlockGrant(changed, "program", "basics", null), original.slice(1));
  assert.equal(setProgramBlockGrant(original, "program", "basics", NaN), original);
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

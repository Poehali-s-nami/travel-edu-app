import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { buildSync } = createRequire(new URL("../cloudflare/d1-worker/package.json", import.meta.url))("esbuild");
const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL("../cloudflare/d1-worker/src/index.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(mod, mod.exports);
const worker = mod.exports.default;
const owner = "owner@example.invalid";
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const env = {
  ADMIN_EMAIL: owner, ALLOWED_ORIGINS: "", FIREBASE_API_KEY: "fixture", FIREBASE_PROJECT_ID: "fixture",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: owner, private_key: privateKey }),
  VIDEO_BUCKET: "fixture", VIDEO_REGION: "fsn1", VIDEO_HETZNER_ACCESS_KEY: "fixture", VIDEO_HETZNER_SECRET_KEY: "fixture",
};

test("only an authorized password session with a confirmed personal password can use delegated Worker administration", async (t) => {
  const token = (name, provider = "password", impersonation = false) =>
    "header." + Buffer.from(JSON.stringify({ name, firebase: { sign_in_provider: provider }, psnImpersonation: impersonation })).toString("base64url") + ".signature";
  const primary = token("owner", "google.com");
  const delegate = token("delegate");
  const ordinary = token("same-display-name");
  const custom = token("delegate", "custom", true);
  const stale = token("delegate", "password", true);
  const lookup = new Map([[primary, "owner"], [delegate, "delegate"], [ordinary, "ordinary"], [custom, "delegate"], [stale, "delegate"]]);
  const profile = { active: { booleanValue: true }, hubAdmin: { booleanValue: true },
    passwordResetRequested: { booleanValue: false }, passwordChangedAt: { timestampValue: "2026-12-08T07:54:29Z" } };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const uid = lookup.get(JSON.parse(init.body).idToken);
      return uid ? Response.json({ users: [{ localId: uid, email: uid === "owner" ? owner : "same@example.invalid" }] }) :
        new Response(null, { status: 401 });
    }
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture" });
    if (url.hostname === "firestore.googleapis.com") {
      const uid = url.pathname.split("/").pop();
      return Response.json({ fields: uid === "delegate" ? profile : { ...profile, hubAdmin: { booleanValue: false } } });
    }
    throw new Error("Unexpected network call");
  });
  const upload = (idToken) => worker.fetch(new Request("https://fixture.invalid/admin/video-upload", {
    method: "POST", headers: { authorization: "Bearer " + idToken, "content-type": "application/json" },
    body: JSON.stringify({ size: 20, mime: "video/mp4" }),
  }), env);
  assert.equal((await upload(primary)).status, 200);
  assert.equal((await upload(delegate)).status, 200);
  assert.equal((await upload(ordinary)).status, 403);
  assert.equal((await upload(custom)).status, 403);
  assert.equal((await upload(stale)).status, 403);
  assert.equal((await upload(token("unverified"))).status, 403);
  profile.passwordResetRequested.booleanValue = true;
  assert.equal((await upload(delegate)).status, 403);
  profile.passwordResetRequested.booleanValue = false;
  profile.active.booleanValue = false;
  assert.equal((await upload(delegate)).status, 403);
  profile.active.booleanValue = true;
  delete profile.passwordChangedAt;
  assert.equal((await upload(delegate)).status, 403);
  assert.equal((await upload(primary)).status, 200);
});

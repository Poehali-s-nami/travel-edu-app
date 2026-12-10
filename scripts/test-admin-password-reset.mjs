import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
  client_email: "test@example.invalid", private_key: privateKey.export({ format: "pem", type: "pkcs8" })
});
process.env.NEXT_PUBLIC_ADMIN_EMAIL = "owner@example.invalid";
const source = readFileSync(new URL("../src/app/api/admin/reset-user-password/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { POST } = new Function("require", "exports", `${compiled}\nreturn exports;`)(
  () => ({ NextResponse: { json: (data, options) => Response.json(data, options) } }), {}
);

async function attempt({ uid = "delegate", caller = "owner", provider = "password", age = 0, delegated = true,
  archived = false, password = "UniqueTemporary123" } = {}) {
  const writes = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url.includes("accounts:lookup")) return Response.json({ users: [{
      localId: caller, email: `${caller}@example.invalid`
    }] });
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "mock-token" });
    if (url.includes("/documents/accessUsers/")) return Response.json({ fields: {
      hubAdmin: { booleanValue: delegated }, active: { booleanValue: true }, archived: { booleanValue: archived }
    } });
    writes.push({ url, body: JSON.parse(init.body) });
    return Response.json({});
  };
  const claims = Buffer.from(JSON.stringify({ auth_time: Math.floor(Date.now() / 1000) - age,
    firebase: { sign_in_provider: provider } })).toString("base64url");
  try {
    const result = await POST(new Request("https://example.invalid/api/admin/reset-user-password", {
      method: "POST", headers: { authorization: `Bearer test.${claims}.test` }, body: JSON.stringify({ uid, password })
    }));
    return { status: result.status, writes };
  } finally { globalThis.fetch = original; }
}

test("a freshly authenticated owner can reset a delegated administrator without changing their role", async () => {
  const { status, writes } = await attempt();
  assert.equal(status, 200);
  assert.equal(writes.length, 2);
  const update = writes[0].body.writes[0];
  assert.equal(update.update.fields.passwordResetRequested.booleanValue, true);
  assert.ok(!update.updateMask.fieldPaths.includes("hubAdmin"));
  assert.deepEqual(writes[1].body, { localId: "delegate", password: "UniqueTemporary123" });
});

test("delegated resets reject unauthorized, stale, custom, self, short and archived requests without writes", async () => {
  for (const [options, status] of [[{ caller: "delegate" }, 403], [{ age: 601 }, 403],
    [{ provider: "custom" }, 403], [{ uid: "owner" }, 403], [{ password: "Short123" }, 400], [{ archived: true }, 400]]) {
    assert.deepEqual(await attempt(options), { status, writes: [] });
  }
});

test("an ordinary employee reset retains the existing password and session rules", async () => {
  assert.equal((await attempt({ delegated: false, age: 1000, password: "Short123" })).status, 200);
});

import { DELETE_STALE_MIGRATION_DOCUMENTS_SQL } from "./migration-cleanup";
import { runScheduledSync } from "./scheduled-sync";
import { signStorageObject, signVideo, type VideoStorageEnv } from "./video-storage";
import { isValidVideoSize, MAX_PRIVATE_TRACK_IMPORT, videoObjectKey, VIDEO_UPLOAD_SIZE_MESSAGE } from "../../../src/lib/video-reference";
import { hasCurrentAccess } from "../../../src/lib/access-expiry";
import { COVER_FORMAT_MESSAGE } from "../../../src/lib/cover-image";
import { serveCover, storeCover } from "./cover-storage";
import { audienceGroupIds, canAccessContent } from "../../../src/lib/content-access";
import { officeGroupId } from "../../../src/lib/training-groups";
import { programResponse, validProgramId } from "./programs";
import { publishedProgramContent } from "../../../src/lib/program-blocks";
import { isDelegatedAdmin, isPasswordSession } from "../../../src/lib/admin-access";
import { createCrmImporter } from "../../../src/lib/crm-import-engine";
import { crmImportJobs, expireCrmJobs, processCrmImportMessage, type CrmImportJobEnv, type CrmImportMessage } from "./crm-import-jobs";
import { adaptiveVideoUrl, serveAdaptiveVideo, type AdaptiveVideoEnv } from "./adaptive-video";
import { readActivity, recordMaterialOpen } from "./activity";

interface Env extends VideoStorageEnv, AdaptiveVideoEnv, CrmImportJobEnv {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  FIREBASE_SERVICE_ACCOUNT_JSON: string;
  CRM_IMPORT_FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  ADMIN_EMAIL: string;
  ALLOWED_ORIGINS: string;
}

type FirestoreValue = {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  stringValue?: string;
  bytesValue?: string;
  referenceValue?: string;
  geoPointValue?: { latitude?: number; longitude?: number };
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
};

type FirestoreDocument = {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
};

const MIGRATED_COLLECTIONS = [
  "materials",
  "tracks",
  "trainingGroups",
  "accessUsers",
  "learningProgress",
  "materialViews",
  "videoCategories",
  "catalogMeta",
  "loginEvents",
  "adminImpersonations",
  "importHistory"
] as const;

const LIVE_SYNC_COLLECTIONS = ["materials", "tracks", "trainingGroups"] as const;
type LiveSyncCollection = (typeof LIVE_SYNC_COLLECTIONS)[number];

let firestoreTokenCache: { token: string; expiresAt: number } | null = null;

function json(data: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("origin") ?? "";
  const allowed = env.ALLOWED_ORIGINS.split(",").map((item) => item.trim());
  let isPreview = false;
  try {
    const url = new URL(origin);
    isPreview = url.protocol === "https:" && url.hostname.endsWith(".psn-hub-next.pages.dev");
  } catch {
    // Missing and malformed origins stay disallowed.
  }
  if (!allowed.includes(origin) && !isPreview) return {};
  return { "access-control-allow-origin": origin, vary: "Origin" };
}

function decode(value: FirestoreValue): unknown {
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("stringValue" in value) return value.stringValue;
  if ("bytesValue" in value) return value.bytesValue;
  if ("referenceValue" in value) return value.referenceValue;
  if ("geoPointValue" in value) return value.geoPointValue;
  if ("arrayValue" in value) return (value.arrayValue?.values ?? []).map(decode);
  if ("mapValue" in value) return decodeFields(value.mapValue?.fields);
  return null;
}

function decodeFields(fields: Record<string, FirestoreValue> = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function bool(value: unknown) {
  return value === true ? 1 : 0;
}

function list(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function stringList(value: unknown) {
  return list(value).filter((item): item is string => typeof item === "string");
}

function documentId(document: FirestoreDocument) {
  return document.name.split("/").pop() ?? "";
}

function parseData(dataJson: string, id: string): Record<string, unknown> & { id: string } {
  return { ...(JSON.parse(dataJson) as Record<string, unknown>), id };
}

function base64Url(input: ArrayBuffer | string) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value: string) {
  return base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function verifyFirebaseUser(request: Request, env: Env) {
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ") || authorization.length > 10000) return null;
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: authorization.slice(7) })
    }
  );
  if (!response.ok) return null;
  return ((await response.json()) as {
    users?: Array<{ localId?: string; email?: string; disabled?: boolean }>;
  }).users?.[0] ?? null;
}

async function verifyAdmin(request: Request, env: Env) {
  const user = await verifyFirebaseUser(request, env);
  if (!user?.localId || user.disabled) return null;
  if (user.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase()) return user;
  if (!isPasswordSession(bearerToken(request))) return null;
  const profile = await readFirestoreDocument(env, await firestoreToken(env), "accessUsers", user.localId);
  return isDelegatedAdmin(decodeFields(profile?.fields)) ? user : null;
}

function bearerToken(request: Request) { return request.headers.get("authorization")?.slice(7) ?? ""; }

async function firestoreToken(env: Env) {
  if (firestoreTokenCache && firestoreTokenCache.expiresAt > Date.now() + 60_000) {
    return firestoreTokenCache.token;
  }
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "";
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
  const account = JSON.parse(raw.trim().startsWith("{") ? raw : atob(raw)) as {
    client_email?: string;
    private_key?: string;
  };
  if (!account.client_email || !account.private_key) throw new Error("Firebase service account is incomplete");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64Url(JSON.stringify({
    iss: account.client_email,
    sub: account.client_email,
    aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/datastore",
    iat: now,
    exp: now + 3600
  }))}`;
  const binary = atob(account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ""));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64Url(signature)}`
    })
  });
  if (!response.ok) throw new Error(`Firebase service authentication failed: ${response.status}`);
  const result = (await response.json()) as { access_token: string; expires_in?: number };
  firestoreTokenCache = {
    token: result.access_token,
    expiresAt: Date.now() + Math.max(60, result.expires_in ?? 3600) * 1000
  };
  return result.access_token;
}

async function readFirestoreDocument(env: Env, token: string, collection: string, id: string) {
  const response = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/` +
      `${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Firestore get failed for ${collection}: ${response.status}`);
  return (await response.json()) as FirestoreDocument;
}

async function readFirestorePage(env: Env, token: string, collection: string, pageToken: string, pageSize: number) {
  const url = new URL(
    `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${collection}`
  );
  url.searchParams.set("pageSize", String(pageSize));
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Firestore list failed for ${collection}: ${response.status}`);
  return (await response.json()) as { documents?: FirestoreDocument[]; nextPageToken?: string };
}

async function countFirestoreCollection(env: Env, token: string, collection: string) {
  const response = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:runAggregationQuery`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        structuredAggregationQuery: {
          aggregations: [{ alias: "count", count: {} }],
          structuredQuery: { from: [{ collectionId: collection }] }
        }
      })
    }
  );
  if (!response.ok) throw new Error(`Firestore count failed for ${collection}: ${response.status}`);
  const body = (await response.text()).trim();
  const rows = body.startsWith("[")
    ? JSON.parse(body) as Array<{ result?: { aggregateFields?: { count?: { integerValue?: string } } } }>
    : body.split(/\r?\n/).filter(Boolean).map((line) =>
        JSON.parse(line) as { result?: { aggregateFields?: { count?: { integerValue?: string } } } });
  return Number(rows.at(-1)?.result?.aggregateFields?.count?.integerValue ?? 0);
}

function normalizedStatement(env: Env, collection: string, id: string, data: Record<string, unknown>) {
  const dataJson = JSON.stringify(data);
  if (collection === "accessUsers") {
    return env.DB.prepare(`INSERT INTO access_users
      (id, crm_id, login, normalized_login, display_name, role, training_role, active, archived,
       claim_state, source, password_reset_requested, office_ids_json, group_ids_json, data_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET crm_id=excluded.crm_id, login=excluded.login,
       normalized_login=excluded.normalized_login, display_name=excluded.display_name, role=excluded.role,
       training_role=excluded.training_role, active=excluded.active, archived=excluded.archived,
       claim_state=excluded.claim_state, source=excluded.source,
       password_reset_requested=excluded.password_reset_requested, office_ids_json=excluded.office_ids_json,
       group_ids_json=excluded.group_ids_json, data_json=excluded.data_json, updated_at=excluded.updated_at`)
      .bind(id, text(data.crmId) || null, text(data.login), text(data.normalizedLogin), text(data.displayName),
        text(data.role) || "user", text(data.trainingRole) || null, bool(data.active), bool(data.archived),
        text(data.claimState) || null, text(data.source) || null, bool(data.passwordResetRequested),
        JSON.stringify(list(data.officeIds)), JSON.stringify(list(data.groupIds)), dataJson, text(data.updatedAt) || null);
  }
  if (collection === "materials") {
    return env.DB.prepare(`INSERT INTO materials
      (id, title, content_type, tab, archived, audience_json, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, content_type=excluded.content_type,
       tab=excluded.tab, archived=excluded.archived, audience_json=excluded.audience_json,
       data_json=excluded.data_json, created_at=excluded.created_at, updated_at=excluded.updated_at`)
      .bind(id, text(data.title), text(data.type), text(data.tab), bool(data.archived),
        JSON.stringify(data.audience ?? { mode: "everyone", roles: [], groupIds: [] }), dataJson,
        text(data.createdAt) || null, text(data.updatedAt) || null);
  }
  if (collection === "tracks") {
    return env.DB.prepare(`INSERT INTO tracks
      (id, title, archived, material_ids_json, audience_json, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, archived=excluded.archived,
       material_ids_json=excluded.material_ids_json, audience_json=excluded.audience_json,
       data_json=excluded.data_json, created_at=excluded.created_at, updated_at=excluded.updated_at`)
      .bind(id, text(data.title), bool(data.archived), JSON.stringify(list(data.materialIds)),
        JSON.stringify(data.audience ?? { mode: "everyone", roles: [], groupIds: [] }), dataJson,
        text(data.createdAt) || null, text(data.updatedAt) || null);
  }
  if (collection === "trainingGroups") {
    return env.DB.prepare(`INSERT INTO training_groups
      (id, name, kind, office_id, archived, material_ids_json, track_ids_json, data_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, office_id=excluded.office_id,
       archived=excluded.archived, material_ids_json=excluded.material_ids_json,
       track_ids_json=excluded.track_ids_json, data_json=excluded.data_json, updated_at=excluded.updated_at`)
      .bind(id, text(data.name), text(data.kind) || "manual", text(data.officeId) || null,
        bool(data.archived), JSON.stringify(list(data.materialIds)), JSON.stringify(list(data.trackIds)),
        dataJson, text(data.updatedAt) || null);
  }
  if (collection === "learningProgress") {
    return env.DB.prepare(`INSERT INTO learning_progress
      (id, user_id, material_id, material_title, completed_at, data_json) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, material_id=excluded.material_id,
       material_title=excluded.material_title, completed_at=excluded.completed_at, data_json=excluded.data_json`)
      .bind(id, text(data.userId), text(data.materialId), text(data.materialTitle), text(data.completedAt), dataJson);
  }
  if (collection === "materialViews") {
    return env.DB.prepare(`INSERT INTO material_views
      (id, material_id, device_id, created_at, data_json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET material_id=excluded.material_id, device_id=excluded.device_id,
       created_at=excluded.created_at, data_json=excluded.data_json`)
      .bind(id, text(data.materialId), text(data.deviceId), text(data.createdAt), dataJson);
  }
  if (["loginEvents", "adminImpersonations", "importHistory"].includes(collection)) {
    return env.DB.prepare(`INSERT INTO audit_events (id, event_type, actor_id, created_at, data_json)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET event_type=excluded.event_type,
       actor_id=excluded.actor_id, created_at=excluded.created_at, data_json=excluded.data_json`)
      .bind(`${collection}:${id}`, collection, text(data.uid) || text(data.adminUid) || null,
        text(data.createdAt) || null, dataJson);
  }
  return env.DB.prepare(`INSERT INTO reference_documents (collection_name, id, data_json, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(collection_name, id) DO UPDATE SET
     data_json=excluded.data_json, updated_at=excluded.updated_at`)
    .bind(collection, id, dataJson, text(data.updatedAt) || null);
}

async function savePage(env: Env, collection: string, documents: FirestoreDocument[], runId: string) {
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const document of documents) {
    const id = documentId(document);
    const data = decodeFields(document.fields);
    const fieldsJson = JSON.stringify(document.fields ?? {});
    statements.push(
      env.DB.prepare(`INSERT INTO firestore_documents
        (collection_name, document_id, fields_json, firestore_create_time, firestore_update_time,
         checksum, migration_run_id, migrated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection_name, document_id) DO UPDATE SET fields_json=excluded.fields_json,
         firestore_create_time=excluded.firestore_create_time, firestore_update_time=excluded.firestore_update_time,
         checksum=excluded.checksum, migration_run_id=excluded.migration_run_id, migrated_at=excluded.migrated_at`)
        .bind(collection, id, fieldsJson, document.createTime ?? null, document.updateTime ?? null,
          await sha256(fieldsJson), runId, now),
      normalizedStatement(env, collection, id, data)
    );
  }
  for (let index = 0; index < statements.length; index += 80) {
    await env.DB.batch(statements.slice(index, index + 80));
  }
}

function deleteDocumentStatements(env: Env, collection: LiveSyncCollection, id: string) {
  const normalizedTables: Record<LiveSyncCollection, string> = {
    materials: "materials",
    tracks: "tracks",
    trainingGroups: "training_groups"
  };
  return [
    env.DB.prepare("DELETE FROM firestore_documents WHERE collection_name = ? AND document_id = ?")
      .bind(collection, id),
    env.DB.prepare(`DELETE FROM ${normalizedTables[collection]} WHERE id = ?`).bind(id)
  ];
}

async function syncDocuments(request: Request, env: Env, headers: HeadersInit) {
  const admin = await verifyAdmin(request, env);
  if (!admin?.email) return json({ message: "Нет прав администратора." }, 403, headers);
  const body = (await request.json()) as { documents?: Array<{ collection?: unknown; id?: unknown }> };
  if (!Array.isArray(body.documents) || body.documents.length < 1 || body.documents.length > 100) {
    return json({ message: "Передайте от 1 до 100 документов." }, 400, headers);
  }

  const seen = new Set<string>();
  const documents: Array<{ collection: LiveSyncCollection; id: string }> = [];
  for (const item of body.documents) {
    const collection = typeof item.collection === "string" ? item.collection : "";
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!LIVE_SYNC_COLLECTIONS.includes(collection as LiveSyncCollection) ||
        !id || id.length > 512 || id.includes("/")) {
      return json({ message: "Недопустимая ссылка на документ." }, 400, headers);
    }
    const key = `${collection}:${id}`;
    if (!seen.has(key)) {
      seen.add(key);
      documents.push({ collection: collection as LiveSyncCollection, id });
    }
  }

  const token = await firestoreToken(env);
  const results: Array<{ collection: LiveSyncCollection; id: string; action: "upserted" | "deleted" }> = [];
  for (const item of documents) {
    const source = await readFirestoreDocument(env, token, item.collection, item.id);
    if (!source) {
      await env.DB.batch(deleteDocumentStatements(env, item.collection, item.id));
      results.push({ ...item, action: "deleted" });
      continue;
    }
    const runId = await ensureLiveSyncRun(env, item.collection, admin.email.toLowerCase());
    await savePage(env, item.collection, [source], runId);
    results.push({ ...item, action: "upserted" });
  }

  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO audit_events (id, event_type, actor_id, created_at, data_json)
    VALUES (?, 'd1LiveSync', ?, ?, ?)`)
    .bind(`d1LiveSync:${crypto.randomUUID()}`, admin.email.toLowerCase(), now,
      JSON.stringify({ documents: results })).run();
  return json({ synced: results.length, results }, 200, headers);
}

async function ensureLiveSyncRun(env: Env, collection: string, initiatedBy: string) {
  const runId = `live-sync:${collection}`;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO migration_runs
    (id, collection_name, status, started_at, completed_at, initiated_by)
    VALUES (?, ?, 'completed', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET completed_at=excluded.completed_at, initiated_by=excluded.initiated_by`)
    .bind(runId, collection, now, now, initiatedBy).run();
  return runId;
}

async function syncConfirmedView(request: Request, env: Env, headers: HeadersInit) {
  const authUser = await verifyFirebaseUser(request, env);
  if (!authUser?.localId || authUser.disabled) {
    return json({ message: "Требуется вход." }, 401, headers);
  }

  const body = (await request.json()) as { materialId?: unknown; deviceId?: unknown };
  const materialId = typeof body.materialId === "string" ? body.materialId.trim() : "";
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
  if (!materialId || !deviceId || materialId.length > 512 || deviceId.length > 512 ||
      materialId.includes("/") || deviceId.includes("/")) {
    return json({ message: "Недопустимые данные просмотра." }, 400, headers);
  }

  const token = await firestoreToken(env);
  const isAdmin = authUser.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
  if (!isAdmin) {
    const profileDocument = await readFirestoreDocument(env, token, "accessUsers", authUser.localId);
    const profile = profileDocument ? decodeFields(profileDocument.fields) : null;
    if (!profile || profile.active !== true || profile.archived === true || !hasCurrentAccess(profile) ||
        profile.passwordResetRequested === true || (profile.claimState ?? "claimed") !== "claimed") {
      return json({ message: "Нет доступа." }, 403, headers);
    }
  }

  const viewId = `${materialId}_${deviceId}`;
  const [material, view] = await Promise.all([
    readFirestoreDocument(env, token, "materials", materialId),
    readFirestoreDocument(env, token, "materialViews", viewId)
  ]);
  const viewData = view ? decodeFields(view.fields) : null;
  if (!material || !view || viewData?.materialId !== materialId || viewData.deviceId !== deviceId) {
    return json({ message: "Подтверждённый просмотр не найден." }, 409, headers);
  }

  const actor = authUser.localId;
  const materialRun = await ensureLiveSyncRun(env, "materials", actor);
  const viewRun = await ensureLiveSyncRun(env, "materialViews", actor);
  await savePage(env, "materials", [material], materialRun);
  await savePage(env, "materialViews", [view], viewRun);

  const materialData = decodeFields(material.fields);
  return json({ synced: true, views: Number(materialData.views ?? 0) }, 200, headers);
}

async function syncConfirmedProgress(request: Request, env: Env, headers: HeadersInit) {
  const authUser = await verifyFirebaseUser(request, env);
  if (!authUser?.localId || authUser.disabled) {
    return json({ message: "Требуется вход." }, 401, headers);
  }
  const body = (await request.json()) as { materialId?: unknown };
  const materialId = typeof body.materialId === "string" ? body.materialId.trim() : "";
  if (!materialId || materialId.length > 512 || materialId.includes("/")) {
    return json({ message: "Некорректный материал." }, 400, headers);
  }

  const token = await firestoreToken(env);
  const progressId = `${authUser.localId}_${materialId}`;
  const progress = await readFirestoreDocument(env, token, "learningProgress", progressId);
  const data = progress ? decodeFields(progress.fields) : null;
  if (!progress || data?.userId !== authUser.localId || data.materialId !== materialId) {
    return json({ message: "Подтверждённый прогресс не найден." }, 409, headers);
  }

  const runId = await ensureLiveSyncRun(env, "learningProgress", authUser.localId);
  await savePage(env, "learningProgress", [progress], runId);
  return json({ synced: true, materialId }, 200, headers);
}

async function completeProgress(request: Request, env: Env, headers: HeadersInit, openOnly = false) {
  const authUser = await verifyFirebaseUser(request, env);
  if (!authUser?.localId || authUser.disabled) {
    return json({ message: "Требуется вход." }, 401, headers);
  }
  const body = (await request.json()) as { materialId?: unknown };
  const materialId = typeof body.materialId === "string" ? body.materialId.trim() : "";
  if (!materialId || materialId.length > 512 || materialId.includes("/")) {
    return json({ message: "Некорректный материал." }, 400, headers);
  }

  const token = await firestoreToken(env);
  const owner = authUser.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
  const profileDocument = owner
    ? null
    : await readFirestoreDocument(env, token, "accessUsers", authUser.localId);
  const profile = profileDocument ? decodeFields(profileDocument.fields) : null;
  const isAdmin = owner || (isPasswordSession(bearerToken(request)) && isDelegatedAdmin(profile));
  if (!isAdmin && (!profile || profile.active !== true || profile.archived === true || !hasCurrentAccess(profile) ||
      profile.passwordResetRequested === true || (profile.claimState ?? "claimed") !== "claimed")) {
    return json({ message: "Нет доступа." }, 403, headers);
  }

  if (profile?.trainingRole === "EXTERNAL" && (await readProgramContent(env, token)).materials.has(materialId)) {
    return json({ message: "Материал доступен только внутри программы." }, 403, headers);
  }
  const materialRow = await env.DB.prepare("SELECT data_json FROM materials WHERE id = ?")
    .bind(materialId).first<{ data_json: string }>();
  if (!materialRow) return json({ message: "Материал недоступен." }, 403, headers);
  const material = parseData(materialRow.data_json, materialId);
  const groupRows = await env.DB.prepare("SELECT id, archived FROM training_groups")
    .all<{ id: string; archived: number }>();
  const activeGroupIds = new Set(groupRows.results.filter((row) => row.archived !== 1).map((row) => row.id));
  const user = {
    trainingRole: text(profile?.trainingRole),
    officeIds: stringList(profile?.officeIds),
    groupIds: stringList(profile?.groupIds)
  };
  if (!isAdmin && (material.archived === true || !canAccessContent(material.audience, user, activeGroupIds))) {
    return json({ message: "Материал недоступен." }, 403, headers);
  }

  if (openOnly) {
    if (!isAdmin && isPasswordSession(bearerToken(request))) {
      await recordMaterialOpen(env.DB, authUser.localId, materialId);
    }
    return json({ ok: true }, 200, headers);
  }

  const progressId = `${authUser.localId}_${materialId}`;
  const fields: Record<string, FirestoreValue> = {
    userId: { stringValue: authUser.localId },
    materialId: { stringValue: materialId },
    materialTitle: { stringValue: text(material.title) },
    completedAt: { timestampValue: new Date().toISOString() }
  };
  const response = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/` +
      `learningProgress/${encodeURIComponent(progressId)}`,
    {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ fields })
    }
  );
  if (!response.ok) throw new Error(`Firestore progress write failed: ${response.status}`);
  const progress = (await response.json()) as FirestoreDocument;
  const d1Synced = await syncSavedProgress(env, progress, authUser.localId);
  return json({ completed: true, materialId, d1Synced }, 200, headers);
}

async function syncSavedProgress(env: Env, progress: FirestoreDocument, uid: string) {
  try {
    const runId = await ensureLiveSyncRun(env, "learningProgress", uid);
    await savePage(env, "learningProgress", [progress], runId);
    return true;
  } catch (error) {
    console.error("Confirmed progress D1 synchronization failed", error);
    return false;
  }
}

function cleanupStatements(env: Env, collection: string, runId: string) {
  const statements = [
    env.DB.prepare(DELETE_STALE_MIGRATION_DOCUMENTS_SQL).bind(collection, runId, runId)
  ];

  const normalizedTables: Record<string, string> = {
    accessUsers: "access_users",
    materials: "materials",
    tracks: "tracks",
    trainingGroups: "training_groups",
    learningProgress: "learning_progress",
    materialViews: "material_views"
  };
  const table = normalizedTables[collection];
  if (table) {
    statements.push(env.DB.prepare(`DELETE FROM ${table}
      WHERE id NOT IN (
        SELECT document_id FROM firestore_documents WHERE collection_name = ?
      )`).bind(collection));
  } else if (["loginEvents", "adminImpersonations", "importHistory"].includes(collection)) {
    statements.push(env.DB.prepare(`DELETE FROM audit_events
      WHERE event_type = ? AND id NOT IN (
        SELECT collection_name || ':' || document_id
        FROM firestore_documents WHERE collection_name = ?
      )`).bind(collection, collection));
  } else {
    statements.push(env.DB.prepare(`DELETE FROM reference_documents
      WHERE collection_name = ? AND id NOT IN (
        SELECT document_id FROM firestore_documents WHERE collection_name = ?
      )`).bind(collection, collection));
  }

  statements.push(env.DB.prepare(`UPDATE migration_runs
    SET status = 'completed', completed_at = ?, error_message = NULL WHERE id = ?`)
    .bind(new Date().toISOString(), runId));
  return statements;
}

async function migrateEntireCollection(env: Env, collection: string, actor: string) {
  const runId = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO migration_runs
    (id, collection_name, status, started_at, initiated_by)
    VALUES (?, ?, 'running', ?, ?)`)
    .bind(runId, collection, new Date().toISOString(), actor).run();

  try {
    const token = await firestoreToken(env);
    let pageToken = "";
    do {
      const page = await readFirestorePage(env, token, collection, pageToken, 100);
      await savePage(env, collection, page.documents ?? [], runId);
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
    await env.DB.batch(cleanupStatements(env, collection, runId));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scheduled migration failed";
    await env.DB.prepare("UPDATE migration_runs SET status='failed', completed_at=?, error_message=? WHERE id=?")
      .bind(new Date().toISOString(), message.slice(0, 1000), runId).run();
    throw error;
  }
}

async function scheduledServiceCollectionSync(env: Env) {
  const failures = await runScheduledSync(
    (collection) => migrateEntireCollection(env, collection, "cloudflare-scheduled-sync"),
    (collection, error) => console.error(`Scheduled ${collection} synchronization failed`, error)
  );
  if (failures.length > 0) {
    throw new Error(`Scheduled synchronization failed for: ${failures.join(", ")}`);
  }
}

async function migratePage(request: Request, env: Env, headers: HeadersInit) {
  const admin = await verifyAdmin(request, env);
  if (!admin?.email) return json({ message: "Нет прав администратора." }, 403, headers);
  const body = (await request.json()) as {
    collection?: string;
    pageToken?: string;
    pageSize?: number;
    runId?: string;
  };
  const collection = body.collection ?? "";
  if (!MIGRATED_COLLECTIONS.includes(collection as (typeof MIGRATED_COLLECTIONS)[number])) {
    return json({ message: "Неизвестная коллекция." }, 400, headers);
  }
  const pageSize = Math.max(1, Math.min(100, Number(body.pageSize) || 100));
  const runId = body.runId || crypto.randomUUID();
  const existingRun = await env.DB.prepare(`SELECT collection_name, status
    FROM migration_runs WHERE id = ?`).bind(runId).first<{
      collection_name: string;
      status: "running" | "completed" | "failed";
    }>();
  if (existingRun && existingRun.collection_name !== collection) {
    return json({ message: "Запуск миграции относится к другой коллекции." }, 409, headers);
  }
  if (body.pageToken && !existingRun) {
    return json({ message: "Продолжение миграции не найдено. Начните коллекцию заново." }, 409, headers);
  }
  if (existingRun?.status === "completed") {
    return json({ message: "Эта миграция уже завершена." }, 409, headers);
  }
  if (!existingRun) {
    await env.DB.prepare(`INSERT INTO migration_runs
      (id, collection_name, status, started_at, initiated_by)
      VALUES (?, ?, 'running', ?, ?)`)
      .bind(runId, collection, new Date().toISOString(), admin.email.toLowerCase()).run();
  } else if (existingRun.status === "failed") {
    await env.DB.prepare(`UPDATE migration_runs
      SET status = 'running', completed_at = NULL, error_message = NULL WHERE id = ?`)
      .bind(runId).run();
  }

  try {
    const token = await firestoreToken(env);
    const page = await readFirestorePage(env, token, collection, body.pageToken ?? "", pageSize);
    const documents = page.documents ?? [];
    await savePage(env, collection, documents, runId);
    if (!page.nextPageToken) {
      await env.DB.batch(cleanupStatements(env, collection, runId));
    }
    return json({
      runId,
      collection,
      copied: documents.length,
      nextPageToken: page.nextPageToken ?? null,
      done: !page.nextPageToken
    }, 200, headers);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Migration failed";
    await env.DB.prepare("UPDATE migration_runs SET status='failed', completed_at=?, error_message=? WHERE id=?")
      .bind(new Date().toISOString(), message.slice(0, 1000), runId).run();
    throw error;
  }
}

async function reconciliation(request: Request, env: Env, headers: HeadersInit) {
  if (!(await verifyAdmin(request, env))) return json({ message: "Нет прав администратора." }, 403, headers);
  const [d1Result, token] = await Promise.all([
    env.DB.prepare(`SELECT collection_name, COUNT(*) AS count
      FROM firestore_documents GROUP BY collection_name ORDER BY collection_name`).all<{
        collection_name: string;
        count: number;
      }>(),
    firestoreToken(env)
  ]);
  const d1Counts = new Map(d1Result.results.map((row) => [row.collection_name, Number(row.count)]));
  const firestoreCounts = await Promise.all(
    MIGRATED_COLLECTIONS.map((collection) => countFirestoreCollection(env, token, collection))
  );
  const collections = MIGRATED_COLLECTIONS.map((collection, index) => {
    const firestore = firestoreCounts[index];
    const d1 = d1Counts.get(collection) ?? 0;
    return { collection, firestore, d1, difference: firestore - d1, matches: firestore === d1 };
  });
  return json({
    checkedAt: new Date().toISOString(),
    matches: collections.every((item) => item.matches),
    collections
  }, 200, headers);
}

async function uploadVideo(request: Request, env: Env, headers: HeadersInit) {
  if (!await verifyAdmin(request, env)) return json({ message: "Требуется доступ администратора." }, 403, headers);
  const input = await request.json().catch(() => null) as { size?: number } | null;
  if (!isValidVideoSize(input?.size)) {
    return json({ message: VIDEO_UPLOAD_SIZE_MESSAGE }, 400, headers);
  }
  const key = `lessons/${crypto.randomUUID()}.mp4`;
  const url = await signVideo(env, key, "PUT", 900, input.size);
  if (!url) return json({ message: "Видеохранилище ещё не подключено." }, 503, headers);
  return json({ url, reference: `hetzner:${key}` }, 200, headers);
}

async function verifyStoredVideo(env: Env, key: string) {
  const url = await signStorageObject(env, key, "HEAD", 60);
  if (!url) return null;
  const head = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (head?.status === 404) return false;
  if (head?.status === 200) {
    return head.headers.get("content-type") === "video/mp4" &&
      isValidVideoSize(Number(head.headers.get("content-length")));
  }

  // Some storage gateways reject signed HEAD. Do not read the full object if Range is ignored.
  const rangeUrl = await signStorageObject(env, key, "GET", 60);
  if (!rangeUrl) return null;
  const range = await fetch(rangeUrl, {
    headers: { range: "bytes=0-0" }, redirect: "manual", signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!range) return null;
  void range.body?.cancel().catch(() => {});
  if (range.status === 404) return false;
  if (range.status !== 206) return null;
  const total = /^bytes 0-0\/([1-9]\d*)$/i.exec(range.headers.get("content-range") ?? "")?.[1];
  return range.headers.get("content-type") === "video/mp4" && isValidVideoSize(Number(total));
}

async function verifyStoredVideos(request: Request, env: Env, headers: HeadersInit) {
  if (!await verifyAdmin(request, env)) return json({ message: "Требуется доступ администратора." }, 403, headers);
  const input = await request.json().catch(() => null) as { references?: unknown } | null;
  const references = input?.references;
  if (!Array.isArray(references) || !references.length || references.length > MAX_PRIVATE_TRACK_IMPORT) {
    return json({ message: "Некорректное число файлов в пакете." }, 400, headers);
  }
  const keys = references.map(videoObjectKey);
  if (keys.some((key) => !key) || new Set(keys).size !== keys.length) {
    return json({ message: "Некорректные или повторяющиеся ссылки." }, 400, headers);
  }
  const invalid: number[] = [];
  for (let start = 0; start < keys.length; start += 4) {
    const batch = await Promise.all(keys.slice(start, start + 4).map((key) => key ? verifyStoredVideo(env, key) : null));
    if (batch.includes(null)) return json({ message: "Не удалось проверить закрытое хранилище." }, 503, headers);
    batch.forEach((valid, index) => { if (!valid) invalid.push(start + index + 1); });
  }
  return invalid.length
    ? json({ message: `Не найдены или не подходят MP4: ${invalid.join(", ")}.` }, 422, headers)
    : json({ verified: keys.length }, 200, headers);
}

async function playbackVideo(request: Request, env: Env, headers: HeadersInit) {
  const authUser = await verifyFirebaseUser(request, env);
  if (!authUser?.localId || authUser.disabled) return json({ message: "Требуется вход." }, 401, headers);
  const input = await request.json().catch(() => null) as { materialId?: unknown } | null;
  const id = input?.materialId;
  if (typeof id !== "string" || !id || id.length > 512 || id.includes("/") || id === "." || id === "..") {
    return json({ message: "Некорректный материал." }, 400, headers);
  }

  const token = await firestoreToken(env);
  const owner = authUser.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
  const profileDocument = owner ? null : await readFirestoreDocument(env, token, "accessUsers", authUser.localId);
  const profile = profileDocument ? decodeFields(profileDocument.fields) : null;
  const isAdmin = owner || (isPasswordSession(bearerToken(request)) && isDelegatedAdmin(profile));
  const denied = () => json({ message: "Видео недоступно." }, 403, headers);
  if (!isAdmin && (!profile || profile.active !== true || profile.archived === true || !hasCurrentAccess(profile) ||
      profile.passwordResetRequested === true || (profile.claimState ?? "claimed") !== "claimed")) return denied();

  const document = await readFirestoreDocument(env, token, "materials", id);
  const material = document ? decodeFields(document.fields) : null;
  const key = videoObjectKey(material?.url);
  if (!material || material.type !== "video" || !key) return denied();
  if (profile?.trainingRole === "EXTERNAL" && (await readProgramContent(env, token)).materials.has(id)) return denied();

  if (!isAdmin) {
    if (material.archived === true) return denied();
    const user = {
      trainingRole: text(profile?.trainingRole),
      officeIds: stringList(profile?.officeIds),
      groupIds: stringList(profile?.groupIds)
    };
    const audience = material.audience;
    const groups = new Set<string>();
    if (!canAccessContent(audience, user, groups)) {
      const memberships = new Set([...user.groupIds, ...user.officeIds.map(officeGroupId)]);
      const matches = [...new Set(audienceGroupIds(audience))]
        .filter((groupId) => memberships.has(groupId) && !groupId.includes("/") && groupId !== "." && groupId !== "..");
      await Promise.all(matches.map(async (groupId) => {
        const group = await readFirestoreDocument(env, token, "trainingGroups", groupId);
        if (group && decodeFields(group.fields).archived !== true) groups.add(groupId);
      }));
    }
    if (!canAccessContent(audience, user, groups)) return denied();
  }

  const remaining = profile?.trainingRole === "EXTERNAL"
    && typeof profile.accessExpiresAtMs === "number"
    ? Math.floor((profile.accessExpiresAtMs - Date.now()) / 1000)
    : Infinity;
  const expiresIn = Math.min(900, remaining);
  if (expiresIn < 1) return denied();
  const url = await signVideo(env, key, "GET", expiresIn);
  const adaptiveUrl = url ? await adaptiveVideoUrl(env, key, remaining, request.url) : null;
  return url ? json({ url, ...(adaptiveUrl ? { adaptiveUrl } : {}) }, 200, headers) : json({ message: "Видеохранилище ещё не подключено." }, 503, headers);
}

async function programBatch(env: Env, token: string, paths: string[], mask?: string[]) {
  const root = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  if (paths.length > 1200) throw new Error("Program document limit exceeded.");
  const result = new Map<string, Record<string, unknown>>();
  for (let offset = 0; offset < paths.length; offset += 100) {
    const response = await fetch(`https://firestore.googleapis.com/v1/${root}:batchGet`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        documents: paths.slice(offset, offset + 100).map((path) => root + "/" + path),
        ...(mask ? { mask: { fieldPaths: mask } } : {}),
      }),
    });
    if (!response.ok) throw new Error(`Program documents unavailable: ${response.status}`);
    const body = (await response.text()).trim();
    const records: Array<{ found?: FirestoreDocument }> = !body ? [] : body.startsWith("[")
      ? JSON.parse(body) : body.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    for (const { found } of records) {
      if (found) result.set(documentId(found), decodeFields(found.fields));
    }
  }
  return result;
}

async function readPrograms(env: Env, token: string) {
  const results: Array<{ id: string; data: Record<string, unknown> }> = [];
  let cursor = "";
  do {
    const page = await readFirestorePage(env, token, "programs", cursor, 100);
    for (const record of page.documents ?? []) {
      results.push({ id: documentId(record), data: decodeFields(record.fields) });
    }
    cursor = page.nextPageToken ?? "";
    if (cursor && results.length >= 1000) throw new Error("Program listing limit exceeded.");
  } while (cursor);
  return results;
}

async function readProgramContent(env: Env, token: string) {
  return publishedProgramContent((await readPrograms(env, token)).map(({ data }) => data),
    async (ids) => [...(await programBatch(env, token, ids.map((id) => `tracks/${id}`), ["materialIds"])).values()]);
}

function matchesProgress(record: Record<string, unknown> | undefined, uid: string, materialId: string) {
  return record?.userId === uid && record?.materialId === materialId;
}

async function completeProgramLesson(env: Env, token: string, uid: string, materialId: string, title: string, ctx?: ExecutionContext) {
  const id = `${uid}_${materialId}`;
  const root = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const url = new URL(`${root}/learningProgress`);
  url.searchParams.set("documentId", id);
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ fields: {
      userId: { stringValue: uid },
      materialId: { stringValue: materialId },
      materialTitle: { stringValue: title },
      completedAt: { timestampValue: new Date().toISOString() },
    } }),
  });
  if (!response.ok) {
    if (response.status === 409) {
      const existing = await readFirestoreDocument(env, token, "learningProgress", id);
      if (existing && matchesProgress(decodeFields(existing.fields), uid, materialId)) {
        const sync = syncSavedProgress(env, existing, uid);
        if (ctx) ctx.waitUntil(sync);
        else await sync;
        return;
      }
    }
    throw new Error(`Firestore program completion failed: ${response.status}`);
  }
  const sync = syncSavedProgress(env, await response.json() as FirestoreDocument, uid);
  if (ctx) ctx.waitUntil(sync);
  else await sync;
}

async function programs(request: Request, env: Env, headers: HeadersInit, ctx?: ExecutionContext) {
  const user = await verifyFirebaseUser(request, env);
  if (!user?.localId || user.disabled || !validProgramId(user.localId)) {
    return json({ message: "Требуется вход." }, 401, headers);
  }
  const input = await request.json<Record<string, unknown>>().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return json({ message: "Некорректный запрос." }, 400, headers);
  }
  const adminPreview = input.adminPreview === true;
  const owner = user.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
  const passwordSession = isPasswordSession(bearerToken(request));
  if (adminPreview && !owner && !passwordSession) return json({ message: "Нет доступа к предпросмотру." }, 403, headers);
  const token = await firestoreToken(env);
  const profile = adminPreview && owner ? null : await readFirestoreDocument(env, token, "accessUsers", user.localId);
  const profileData = profile ? decodeFields(profile.fields) : null;
  const delegated = isDelegatedAdmin(profileData);
  if (adminPreview && !owner && !delegated) return json({ message: "Нет доступа к предпросмотру." }, 403, headers);
  const uid = user.localId;
  const result = await programResponse(input, profileData, {
    listPrograms: () => readPrograms(env, token),
    readMany: (collection, ids) => programBatch(env, token, ids.map((id) => `${collection}/${id}`),
      collection === "materials" && (input.action === "overview" || input.action === "open")
        ? ["title", "archived", "type", "audience", ...(input.action === "open" ? ["description"] : [])] : undefined),
    async readGrants(programId) {
      return (await programBatch(env, token, [`programAccess/${uid}/programs/${programId}`])).get(programId)?.grants;
    },
    async readCompleted(materialIds) {
      const records = await programBatch(env, token, materialIds.map((id) => `learningProgress/${uid}_${id}`), ["userId", "materialId"]);
      return new Set(materialIds.filter((id) => matchesProgress(records.get(`${uid}_${id}`), uid, id)));
    },
    complete: (materialId, title) => completeProgramLesson(env, token, uid, materialId, title, ctx),
    sign: (key, expiresIn) => signVideo(env, key, "GET", expiresIn),
    signAdaptive: (key, expiresIn) => adaptiveVideoUrl(env, key, expiresIn, request.url),
  }, Date.now, adminPreview);
  if (!adminPreview && result.status === 200 && input.action === "lesson" && validProgramId(input.materialId) &&
      !owner && !delegated && passwordSession) {
    const write = recordMaterialOpen(env.DB, uid, input.materialId).catch(() => console.warn("Program activity write failed"));
    if (ctx) ctx.waitUntil(write);
    else await write;
  }
  return json(result.body, result.status, headers);
}

async function catalog(request: Request, env: Env, headers: HeadersInit) {
  const authUser = await verifyFirebaseUser(request, env);
  if (!authUser?.localId || authUser.disabled) {
    return json({ message: "Требуется вход." }, 401, headers);
  }
  const owner = authUser.email?.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
  const profileDocument = owner
    ? null
    : await readFirestoreDocument(env, await firestoreToken(env), "accessUsers", authUser.localId);
  const profile = profileDocument ? decodeFields(profileDocument.fields) : null;
  const isAdmin = owner || (isPasswordSession(bearerToken(request)) && isDelegatedAdmin(profile));
  if (!isAdmin && (!profile || profile.active !== true || profile.archived === true || !hasCurrentAccess(profile) ||
      profile.passwordResetRequested === true || (profile.claimState ?? "claimed") !== "claimed")) {
    return json({ message: "Нет доступа." }, 403, headers);
  }

  const [materialRows, trackRows, groupRows] = await Promise.all([
    env.DB.prepare("SELECT id, data_json FROM materials").all<{ id: string; data_json: string }>(),
    env.DB.prepare("SELECT id, data_json FROM tracks").all<{ id: string; data_json: string }>(),
    env.DB.prepare("SELECT id, archived FROM training_groups").all<{ id: string; archived: number }>()
  ]);
  const activeGroupIds = new Set(groupRows.results.filter((row) => row.archived !== 1).map((row) => row.id));
  const user = {
    trainingRole: text(profile?.trainingRole),
    officeIds: stringList(profile?.officeIds),
    groupIds: stringList(profile?.groupIds)
  };
  const visible = (item: Record<string, unknown>) => isAdmin ||
    (item.archived !== true && canAccessContent(item.audience, user, activeGroupIds));
  const programContent = user.trainingRole === "EXTERNAL" && !isAdmin
    ? await readProgramContent(env, await firestoreToken(env)) : null;
  const materials = materialRows.results
    .map((row) => parseData(row.data_json, row.id))
    .filter((item) => !programContent?.materials.has(item.id) && visible(item));
  const materialIds = new Set(materials.map((item) => item.id));
  const tracks = trackRows.results
    .map((row) => parseData(row.data_json, row.id))
    .filter((item) => !programContent?.tracks.has(item.id) && visible(item) &&
      stringList(item.materialIds).every((id) => materialIds.has(id)));
  return json(
    { materials, tracks },
    200,
    { ...headers, "cache-control": "private, no-store", vary: "Origin, Authorization" }
  );
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const headers = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          "access-control-allow-headers": "authorization,content-type,range",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-max-age": "86400"
        }
      });
    }
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        return json({ ok: row?.ok === 1, service: "psn-hub-data-api" }, 200, headers);
      }
      if (request.method === "GET" && url.pathname === "/v1/catalog") {
        return await catalog(request, env, headers);
      }
      if (request.method === "GET" && url.pathname.startsWith("/v1/adaptive/")) {
        return await serveAdaptiveVideo(request, env, headers);
      }
      if (request.method === "POST" && url.pathname === "/v1/programs") {
        return await programs(request, env, { ...headers, "cache-control": "private, no-store" }, ctx);
      }
      if (request.method === "GET" && url.pathname.startsWith("/covers/")) {
        return await serveCover(url.pathname, env);
      }
      if (request.method === "POST" && url.pathname === "/admin/cover-upload") {
        const privateHeaders = { ...headers, "cache-control": "private, no-store" };
        if (!await verifyAdmin(request, env)) return json({ message: "Требуется доступ администратора." }, 403, privateHeaders);
        const result = await storeCover(request, env);
        if (result.status === 200) return json({ url: result.url }, 200, privateHeaders);
        return json({
          message: result.status === 503 ? "Не удалось сохранить обложку в хранилище." : COVER_FORMAT_MESSAGE
        }, result.status, privateHeaders);
      }
      if (request.method === "POST" && url.pathname === "/admin/video-upload") {
        return await uploadVideo(request, env, { ...headers, "cache-control": "private, no-store" });
      }
      if (request.method === "POST" && url.pathname === "/admin/video-verify-objects") {
        return await verifyStoredVideos(request, env, { ...headers, "cache-control": "private, no-store" });
      }
      if (request.method === "POST" && url.pathname === "/v1/video-playback") {
        return await playbackVideo(request, env, { ...headers, "cache-control": "private, no-store" });
      }
      if (request.method === "POST" && url.pathname === "/admin/sync-documents") {
        return await syncDocuments(request, env, headers);
      }
      if (request.method === "POST" && url.pathname === "/admin/crm-import-jobs") {
        const privateHeaders = { ...headers, "cache-control": "private, no-store" };
        const admin = await verifyAdmin(request, env);
        if (!admin?.localId) return json({ message: "Нет прав администратора." }, 403, privateHeaders);
        if (!crmImportCredentials(env)) return json({ message: "Для фонового импорта не настроен отдельный сервисный аккаунт." }, 503, privateHeaders);
        return await crmImportJobs(request, env, admin.localId, privateHeaders);
      }
      if (request.method === "POST" && url.pathname === "/v1/confirmed-view") {
        return await syncConfirmedView(request, env, headers);
      }
      if (request.method === "POST" && url.pathname === "/v1/confirmed-progress") {
        return await syncConfirmedProgress(request, env, headers);
      }
      if (request.method === "POST" && url.pathname === "/v1/complete-progress") {
        return await completeProgress(request, env, headers);
      }
      if (request.method === "POST" && url.pathname === "/v1/material-open") {
        return await completeProgress(request, env, { ...headers, "cache-control": "private, no-store" }, true);
      }
      if (request.method === "POST" && url.pathname === "/admin/activity") {
        const privateHeaders = { ...headers, "cache-control": "private, no-store" };
        if (!await verifyAdmin(request, env)) return json({ message: "Требуется доступ администратора." }, 403, privateHeaders);
        const result = await readActivity(env.DB, await request.json().catch(() => null));
        return json(result.body, result.status, privateHeaders);
      }
      if (request.method === "POST" && url.pathname === "/admin/migrate-page") {
        return await migratePage(request, env, headers);
      }
      if (request.method === "GET" && url.pathname === "/admin/reconciliation") {
        return await reconciliation(request, env, headers);
      }
      return json({ message: "Not found" }, 404, headers);
    } catch (error) {
      console.error("D1 API request failed", error);
      return json({ message: "Временная ошибка сервиса данных." }, 503, headers);
    }
  },
  async queue(batch: MessageBatch<CrmImportMessage>, env: Env) {
    const credentials = crmImportCredentials(env);
    if (!credentials) {
      for (const message of batch.messages) message.retry({ delaySeconds: 180 });
      return;
    }
    const importer = createCrmImporter({ adminEmail: env.ADMIN_EMAIL, apiKey: env.FIREBASE_API_KEY,
      projectId: env.FIREBASE_PROJECT_ID, serviceAccountJson: credentials, background: true });
    for (const message of batch.messages) {
      try {
        const result = await processCrmImportMessage(env, message.body, {
          canContinue: importer.canContinue,
          importBatch: importer.importBatch,
          syncGroups: async (ids) => {
            const token = await firestoreToken(env);
            const records = await Promise.all(ids.map((id) => readFirestoreDocument(env, token, "trainingGroups", id)));
            const groups = records.filter((record): record is FirestoreDocument => record !== null);
            if (groups.length !== ids.length) throw new Error("Office group missing after import");
            await savePage(env, "trainingGroups", groups, await ensureLiveSyncRun(env, "trainingGroups", "crm-background-import"));
          },
        });
        if (result === "retry" || result === "wait") message.retry({ delaySeconds: result === "wait" ? 180 : 15 });
        else message.ack();
      } catch {
        message.retry({ delaySeconds: 30 });
      }
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduledServiceCollectionSync(env));
    if (env.CRM_IMPORT_QUEUE) ctx.waitUntil(expireCrmJobs(env));
  }
};

function crmImportCredentials(env: Env) {
  return env.CRM_IMPORT_FIREBASE_SERVICE_ACCOUNT_JSON ||
    (env.FIREBASE_PROJECT_ID === "psn-hub-video-staging" ? env.FIREBASE_SERVICE_ACCOUNT_JSON : "");
}


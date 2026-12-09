import { TEMP_PASSWORD_PATTERN, type ImportRequest, type ImportUser } from "../../../src/lib/crm-import-engine";

const maxInputBytes = 700_000;
const maxUsers = 5000;
const batchSize = 4;
const maxAttempts = 4;
const inputLifetime = 24 * 60 * 60 * 1000;
const leaseDuration = 16 * 60 * 1000;
const identifier = /^[\w-]{1,128}$/;
const jobIdentifier = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const encoder = new TextEncoder();
const counters = ["created", "updated", "skipped", "imported", "rotatedPasswords", "archivedWithoutLogin", "conflicts", "syncWarnings", "archiveSkipped"] as const;
type Totals = Partial<Record<(typeof counters)[number], number>>;
type Job = { id: string; actor_id: string; status: "queued" | "running" | "paused" | "completed" | "expired";
  encrypted_input: string | null; total: number; processed: number; attempts: number; lease_until: number | null; result_json: string; updated_at: number };
export type CrmImportMessage = { jobId: string };
export type CrmImportJobEnv = { DB: D1Database; CRM_IMPORT_QUEUE?: Queue<CrmImportMessage>; CRM_IMPORT_JOB_KEY?: string; };
type JobInput = { temporaryPassword: string; users: ImportUser[]; archiveMissing?: boolean; blockedCrmIdsWithoutLogin?: string[] };

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function fromBase64(value: string) { return Uint8Array.from(atob(value), (char) => char.charCodeAt(0)); }

async function encryptionKey(secret: string) {
  const key = fromBase64(secret);
  if (key.length !== 32) throw new Error("Invalid CRM import encryption key");
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptCrmInput(secret: string, id: string, actor: string, value: JobInput) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(`${id}:${actor}`) },
    await encryptionKey(secret), encoder.encode(JSON.stringify(value)));
  return `${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptCrmInput(secret: string, id: string, actor: string, value: string): Promise<JobInput> {
  const [iv, ciphertext] = value.split(".");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(`${id}:${actor}`) },
    await encryptionKey(secret), fromBase64(ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}

function validUsers(value: unknown): value is ImportUser[] {
  if (!Array.isArray(value) || !value.length || value.length > maxUsers) return false;
  const seen = new Set<string>();
  const text = (value: unknown) => typeof value === "string" && value.length <= 500;
  const optional = (value: unknown) => value === undefined || text(value);
  const list = (value: unknown) => value === undefined || (Array.isArray(value) && value.length <= 32 && value.every(text));
  return value.every((user) => {
    if (!user || typeof user !== "object" || !text(user.login) || !user.login.trim() || !text(user.displayName) ||
      typeof user.active !== "boolean" || (user.isBlocked !== undefined && typeof user.isBlocked !== "boolean") ||
      (user.loginSource !== undefined && user.loginSource !== "name_fallback" && user.loginSource !== "crm_login") ||
      ![user.crmId, user.office, user.city, user.position, user.email, user.phone].every(optional) ||
      ![user.officeIds, user.offices, user.crmUserTypes].every(list) ||
      (user.officeLinks !== undefined && (!Array.isArray(user.officeLinks) || user.officeLinks.length > 32 ||
        !user.officeLinks.every((link: unknown) => !!link && typeof link === "object" &&
          ["id", "name", "city"].every((key) => text((link as Record<string, unknown>)[key])))))) return false;
    const login = `login:${user.login.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}`;
    const crm = user.crmId?.trim() ? `crm:${user.crmId.trim()}` : "";
    if (seen.has(login) || (crm && seen.has(crm))) return false;
    seen.add(login);
    if (crm) seen.add(crm);
    return true;
  });
}

function importFields(users: ImportUser[]) {
  return users.map(({ crmId, login, loginSource, displayName, office, officeIds, offices, officeLinks, city, position, crmUserTypes, email, phone, active, isBlocked }) => ({
    crmId, login, loginSource, displayName, office, officeIds, offices,
    officeLinks: officeLinks?.map(({ id, name, city }) => ({ id, name, city })), city, position, crmUserTypes, email, phone, active, isBlocked
  }));
}

export async function expireCrmJobs(env: CrmImportJobEnv, now = Date.now()) {
  await env.DB.prepare("UPDATE crm_import_jobs SET status='expired', encrypted_input=NULL WHERE expires_at<=? AND status IN ('queued','paused')")
    .bind(now).run();
  await env.DB.prepare("UPDATE crm_import_jobs SET status='expired', encrypted_input=NULL, lease_id=NULL, lease_until=NULL WHERE expires_at<=? AND status='running' AND lease_until<=?")
    .bind(now, now).run();
}

function jobView(job: Job | null) {
  return job && { id: job.id, status: job.status, total: job.total, processed: job.processed,
    result: JSON.parse(job.result_json) as Totals, updatedAt: job.updated_at };
}

async function readJob(env: CrmImportJobEnv, id: string) {
  return env.DB.prepare("SELECT * FROM crm_import_jobs WHERE id=?").bind(id).first<Job>();
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body || Number(request.headers.get("content-length")) > maxInputBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, content = "";
  while (true) {
    const state = await reader.read();
    if (state.done) break;
    size += state.value.byteLength;
    if (size > maxInputBytes) { await reader.cancel(); return null; }
    content += decoder.decode(state.value, { stream: true });
  }
  const data: unknown = JSON.parse(content + decoder.decode());
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
}

export async function crmImportJobs(request: Request, env: CrmImportJobEnv, actor: string, headers: HeadersInit) {
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
  if (!env.CRM_IMPORT_QUEUE || !env.CRM_IMPORT_JOB_KEY) return reply({ message: "Фоновый импорт не подключён." }, 503);
  if (!identifier.test(actor)) return reply({ message: "Нет прав администратора." }, 403);
  const input = await readBody(request).catch(() => null);
  if (!input) return reply({ message: "Некорректный запрос или слишком большой файл." }, 400);
  const now = Date.now();
  await expireCrmJobs(env, now);
  if (input.action === "status") {
    const job = await env.DB.prepare("SELECT * FROM crm_import_jobs WHERE actor_id=? ORDER BY created_at DESC LIMIT 1")
      .bind(actor).first<Job>();
    return reply({ job: jobView(job) });
  }
  if (typeof input.id !== "string" || !jobIdentifier.test(input.id)) return reply({ message: "Некорректное задание." }, 400);
  const id = input.id;
  let job = await readJob(env, id);
  if (job && job.actor_id !== actor) return reply({ message: "Задание не найдено." }, 404);
  if (input.action === "start" && !job) {
    const blocked = input.blockedCrmIdsWithoutLogin;
    if ((input.archiveMissing !== undefined && typeof input.archiveMissing !== "boolean") ||
        (input.archiveMissing && input.fullExportConfirmed !== true) ||
        (blocked !== undefined && (!Array.isArray(blocked) || blocked.length > maxUsers ||
          !blocked.every((id) => typeof id === "string" && id.trim().length > 0 && id.length <= 128)))) {
      return reply({ message: "Архивация требует подтверждённой полной выгрузки или корректных CRM ID заблокированных пользователей." }, 400);
    }
    if (!validUsers(input.users) || typeof input.temporaryPassword !== "string" || input.temporaryPassword.length > 128 ||
        !TEMP_PASSWORD_PATTERN.test(input.temporaryPassword)) return reply({ message: "Проверьте пользователей и временный пароль." }, 400);
    const encrypted = await encryptCrmInput(env.CRM_IMPORT_JOB_KEY, id, actor,
      { users: importFields(input.users), temporaryPassword: input.temporaryPassword, archiveMissing: input.archiveMissing === true,
        blockedCrmIdsWithoutLogin: blocked as string[] | undefined });
    await env.DB.prepare("INSERT OR IGNORE INTO crm_import_jobs (id,actor_id,status,encrypted_input,total,created_at,updated_at,expires_at) VALUES (?,?,'queued',?,?,?,?,?)")
      .bind(id, actor, encrypted, input.users.length, now, now, now + inputLifetime).run();
    job = await readJob(env, id);
    if (!job || job.actor_id !== actor) return reply({ message: "Уже выполняется другой CRM-импорт или он ожидает продолжения." }, 409);
  } else if (input.action === "resume") {
    if (!job) return reply({ message: "Задание не найдено." }, 404);
    if (job.status === "paused" || (job.status === "running" && (job.lease_until ?? Infinity) <= now)) {
      await env.DB.prepare("UPDATE crm_import_jobs SET status='queued', attempts=0, lease_id=NULL, lease_until=NULL, updated_at=? WHERE id=? AND actor_id=? AND (status='paused' OR (status='running' AND lease_until<=?))")
        .bind(now, id, actor, now).run();
      job = await readJob(env, id);
    }
  } else if (input.action !== "start") return reply({ message: "Неизвестное действие." }, 400);
  let deliveryDelayed = false;
  if (job?.status === "queued") {
    try { await env.CRM_IMPORT_QUEUE.send({ jobId: id }); }
    catch { deliveryDelayed = true; }
  }
  return reply({ job: jobView(job), deliveryDelayed }, 202);
}

export async function processCrmImportMessage(env: CrmImportJobEnv, message: CrmImportMessage, deps: {
  canContinue: (actor: string) => Promise<boolean>;
  importBatch: (input: ImportRequest, finalize?: boolean) => Promise<{ status: number; data: unknown }>;
  syncGroups: (ids: string[]) => Promise<void>;
}, now = Date.now) {
  if (!env.CRM_IMPORT_QUEUE || !env.CRM_IMPORT_JOB_KEY || !message || !jobIdentifier.test(message.jobId)) return "ack";
  await expireCrmJobs(env, now());
  const current = await readJob(env, message.jobId);
  if (current?.status === "running") {
    if ((current.lease_until ?? Infinity) > now()) return "wait";
    await env.DB.prepare("UPDATE crm_import_jobs SET status='paused', lease_id=NULL, lease_until=NULL, updated_at=? WHERE id=? AND status='running' AND lease_until<=?")
      .bind(now(), current.id, now()).run();
    return "ack";
  }
  if (!current?.encrypted_input || current.status !== "queued") return "ack";
  const lease = crypto.randomUUID();
  const claim = await env.DB.prepare("UPDATE crm_import_jobs SET status='running', lease_id=?, lease_until=?, attempts=attempts+1, updated_at=? WHERE id=? AND status='queued' AND processed=?")
    .bind(lease, now() + leaseDuration, now(), current.id, current.processed).run();
  if (claim.meta.changes !== 1) return "wait";
  let applied = false;
  try {
    if (!(await deps.canContinue(current.actor_id))) {
      await env.DB.prepare("UPDATE crm_import_jobs SET status='expired', encrypted_input=NULL, lease_id=NULL, lease_until=NULL, updated_at=? WHERE id=? AND lease_id=?")
        .bind(now(), current.id, lease).run();
      return "ack";
    }
    const input = await decryptCrmInput(env.CRM_IMPORT_JOB_KEY, current.id, current.actor_id, current.encrypted_input);
    const users = input.users.slice(current.processed, current.processed + batchSize);
    const needsFinalization = input.archiveMissing || Boolean(input.blockedCrmIdsWithoutLogin?.length);
    const finalize = current.processed === current.total && needsFinalization;
    const totals = JSON.parse(current.result_json) as Totals;
    const canArchiveMissing = finalize && input.archiveMissing && !totals.conflicts;
    if (finalize && input.archiveMissing && !canArchiveMissing) totals.archiveSkipped = 1;
    const batch = !finalize || canArchiveMissing || input.blockedCrmIdsWithoutLogin?.length
      ? await deps.importBatch({ users, temporaryPassword: input.temporaryPassword,
        archiveMissing: Boolean(canArchiveMissing),
        allCrmIds: finalize ? input.users.map((user) => user.crmId?.trim() ?? "").filter(Boolean) : undefined,
        allUserKeys: canArchiveMissing ? input.users.flatMap((user) => [
          user.crmId?.trim() ? `crm:${user.crmId.trim()}` : "",
          `login:${user.login.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}`,
        ].filter(Boolean)) : undefined,
        blockedCrmIdsWithoutLogin: finalize ? input.blockedCrmIdsWithoutLogin : undefined }, Boolean(finalize))
      : { status: 200, data: {} };
    if (batch.status !== 200) throw new Error("CRM batch failed");
    applied = true;
    const data = batch.data as Record<string, unknown>;
    for (const key of counters) {
      const n = key === "conflicts" ? (Array.isArray(data.conflicts) ? data.conflicts.length : 0) : data[key];
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) totals[key] = (totals[key] ?? 0) + n;
    }
    const groups = Array.isArray(data.updatedGroupIds) ? data.updatedGroupIds.filter((id): id is string => typeof id === "string") : [];
    if (groups.length) {
      try { await deps.syncGroups(groups); }
      catch { totals.syncWarnings = (totals.syncWarnings ?? 0) + 1; }
    }
    const processed = current.processed + users.length;
    const done = processed === current.total && (!needsFinalization || finalize);
    const saved = await env.DB.prepare("UPDATE crm_import_jobs SET status=?, processed=?, attempts=0, encrypted_input=CASE WHEN ?=1 THEN NULL ELSE encrypted_input END, lease_id=NULL, lease_until=NULL, result_json=?, updated_at=? WHERE id=? AND lease_id=? AND status='running'")
      .bind(done ? "completed" : "queued", processed, done ? 1 : 0, JSON.stringify(totals), now(), current.id, lease).run();
    if (saved.meta.changes !== 1) return "ack";
    if (!done) await env.CRM_IMPORT_QUEUE.send({ jobId: current.id });
    return "ack";
  } catch {
    const paused = applied || current.attempts + 1 >= maxAttempts;
    const saved = await env.DB.prepare("UPDATE crm_import_jobs SET status=?, lease_id=NULL, lease_until=NULL, updated_at=? WHERE id=? AND lease_id=? AND status='running'")
      .bind(paused ? "paused" : "queued", now(), current.id, lease).run();
    return saved.meta.changes === 1 && paused ? "ack" : "retry";
  }
}

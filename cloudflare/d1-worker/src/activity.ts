import { activityDay, activityRange } from "../../../src/lib/activity-dates";

export async function recordMaterialOpen(db: D1Database, userId: string, materialId: string, now = Date.now()) {
  await db.prepare("INSERT OR IGNORE INTO learner_material_opens (activity_day, user_id, material_id) VALUES (?, ?, ?)")
    .bind(activityDay(now), userId, materialId).run();
}

const aggregate = `
  SELECT (SELECT COUNT(*) FROM opens) AS views,
         (SELECT COUNT(*) FROM completions) AS completed,
         (SELECT COUNT(*) FROM (SELECT user_id FROM opens UNION SELECT user_id FROM completions)) AS active
`;

export async function readActivity(db: D1Database, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { status: 400, body: { message: "Некорректный запрос." } };
  const { from, to, trackId = "" } = input as Record<string, unknown>;
  const range = activityRange(from, to);
  if (!range || typeof trackId !== "string" || trackId.length > 512 || /[\\/]/.test(trackId)) {
    return { status: 400, body: { message: "Выберите период до 366 дней и корректный трек." } };
  }
  const { from: first, to: last, startUtc, endUtc } = range;
  const statement = trackId
    ? db.prepare(`
      WITH selected AS (SELECT DISTINCT j.value AS id FROM tracks t, json_each(t.material_ids_json) j WHERE t.id = ?),
           opens AS (SELECT v.user_id FROM selected JOIN learner_material_opens v ON v.material_id = selected.id
                     WHERE v.activity_day BETWEEN ? AND ?),
           completions AS (SELECT p.user_id FROM selected JOIN learning_progress p ON p.material_id = selected.id
                           WHERE p.completed_at >= ? AND p.completed_at < ? AND p.user_id <> '')
      ${aggregate}`).bind(trackId, first, last, startUtc, endUtc)
    : db.prepare(`
      WITH opens AS (SELECT user_id FROM learner_material_opens WHERE activity_day BETWEEN ? AND ?),
           completions AS (SELECT user_id FROM learning_progress WHERE completed_at >= ? AND completed_at < ? AND user_id <> '')
      ${aggregate}`).bind(first, last, startUtc, endUtc);
  const counts = await statement.first<{ views: number; completed: number; active: number }>();
  return { status: 200, body: counts ?? { views: 0, completed: 0, active: 0 } };
}

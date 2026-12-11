import { activityDay, activityRange } from "../../../src/lib/activity-dates";
import type { ActivityLesson, ActivityPerson, ActivityTotals } from "../../../src/lib/activity-report";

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
  const { from, to, trackId = "", metric, page = 0, userId } = input as Record<string, unknown>;
  const range = activityRange(from, to);
  if (!range || typeof trackId !== "string" || trackId.length > 512 || /[\\/]/.test(trackId)) {
    return { status: 400, body: { message: "Выберите период до 366 дней и корректный трек." } };
  }
  const { from: first, to: last, startUtc, endUtc } = range;
  if ((metric !== undefined && metric !== "active" && metric !== "views" && metric !== "completed") ||
      typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > 100_000 ||
      (userId !== undefined && (!metric || typeof userId !== "string" || !userId || userId.length > 512))) {
    return { status: 400, body: { message: "Некорректные параметры детализации." } };
  }

  const selected = trackId
    ? "selected AS (SELECT DISTINCT j.value AS id FROM tracks t, json_each(t.material_ids_json) j WHERE t.id = ?),"
    : "";
  const trackJoin = (alias: "p" | "v") => trackId ? `JOIN selected ON selected.id = ${alias}.material_id` : "";
  const cte = `WITH ${selected}
     opens AS (SELECT v.user_id, v.material_id FROM learner_material_opens v ${trackJoin("v")}
               WHERE v.activity_day BETWEEN ? AND ? ${userId ? "AND v.user_id = ?" : ""}),
     completions AS (SELECT p.user_id, p.material_id, p.material_title, p.completed_at FROM learning_progress p ${trackJoin("p")}
                     WHERE p.completed_at >= ? AND p.completed_at < ? AND p.user_id <> '' ${userId ? "AND p.user_id = ?" : ""})`;
  const filter = typeof userId === "string" ? [userId] : [];
  const values = [...(trackId ? [trackId] : []), first, last, ...filter, startUtc, endUtc, ...filter];
  if (!metric) {
    const counts = await db.prepare(`${cte} ${aggregate}`).bind(...values).first<ActivityTotals>();
    return { status: 200, body: counts ?? { views: 0, completed: 0, active: 0 } };
  }

  if (userId) {
    const limit = 40;
    const { results } = await db.prepare(`${cte},
      lessons AS (
        SELECT material_id, COUNT(*) AS views, NULL AS completed_at, NULL AS saved_title FROM opens GROUP BY material_id
        UNION ALL SELECT material_id, 0, completed_at, material_title FROM completions
      )
      SELECT l.material_id AS id, COALESCE(NULLIF(m.title, ''), NULLIF(MAX(l.saved_title), ''), 'Материал недоступен') AS title,
             SUM(l.views) AS views, MAX(l.completed_at) AS completedAt
      FROM lessons l LEFT JOIN materials m ON m.id = l.material_id
      GROUP BY l.material_id ORDER BY completedAt DESC, title, id LIMIT ? OFFSET ?`)
      .bind(...values, limit + 1, page * limit).all<ActivityLesson>();
    return { status: 200, body: { rows: results.slice(0, limit), hasMore: results.length > limit } };
  }

  const limit = 25;
  const having = metric === "views" ? "HAVING SUM(e.views) > 0" : metric === "completed" ? "HAVING SUM(e.completed) > 0" : "";
  const { results } = await db.prepare(`${cte},
    events AS (SELECT user_id, COUNT(*) AS views, 0 AS completed FROM opens GROUP BY user_id
               UNION ALL SELECT user_id, 0, COUNT(*) FROM completions GROUP BY user_id)
    SELECT e.user_id AS id, COALESCE(NULLIF(u.display_name, ''), 'Имя не указано') AS name,
           SUM(e.views) AS views, SUM(e.completed) AS completed
    FROM events e LEFT JOIN access_users u ON u.id = e.user_id
    GROUP BY e.user_id ${having} ORDER BY name, id LIMIT ? OFFSET ?`)
    .bind(...values, limit + 1, page * limit).all<ActivityPerson>();
  return { status: 200, body: { rows: results.slice(0, limit), hasMore: results.length > limit } };
}

const dayMs = 86_400_000;
const offsetMs = 5 * 60 * 60 * 1000;
const timeZone = "Asia/Qyzylorda";

export function activityDay(now = Date.now()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function shiftActivityDay(day: string, count: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + count * dayMs).toISOString().slice(0, 10);
}

function parseDay(value: unknown) {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return null;
  const stamp = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value ? stamp : null;
}

export function activityRange(from: unknown, to: unknown, now = Date.now()) {
  const start = parseDay(from);
  const end = parseDay(to);
  if (start === null || end === null || start > end || end - start > 365 * dayMs || String(to) > activityDay(now)) return null;
  // Hub activity starts after Kazakhstan moved to UTC+5. Use a prefix to include all ISO fractional precisions.
  const boundary = (stamp: number) => new Date(stamp - offsetMs).toISOString().slice(0, 19);
  return { from: from as string, to: to as string, startUtc: boundary(start), endUtc: boundary(end + dayMs) };
}

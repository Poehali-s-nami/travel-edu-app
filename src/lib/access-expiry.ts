export function hasCurrentAccess(
  profile: { trainingRole?: unknown; accessExpiresAtMs?: unknown; crmStudent?: unknown },
  now = Date.now()
) {
  if (profile.trainingRole !== "EXTERNAL") return true;
  const expiresAt = profile.accessExpiresAtMs;
  if (profile.crmStudent === true && expiresAt == null) return true;
  return typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && now < expiresAt;
}

// The selected day is inclusive in Kazakhstan (UTC+05:00).
export function courseAccessEnd(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const midnight = Date.parse(date + "T00:00:00+05:00");
  return courseAccessDate(midnight + 86_400_000) === date ? midnight + 86_400_000 : NaN;
}

export function courseAccessDate(expiresAt?: number | null) {
  if (!expiresAt || !Number.isFinite(expiresAt)) return "";
  const date = new Date(expiresAt + 5 * 3_600_000 - 1);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

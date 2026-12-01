import { officeGroupId } from "./training-groups";

export const AUDIENCE_ROLES = ["HEAD", "MANAGER", "EMPLOYEE", "PARTNER", "EXTERNAL"] as const;

function readAudience(value: unknown) {
  return value && typeof value === "object" ? value as { mode?: unknown; roles?: unknown; groupIds?: unknown } : null;
}

export function audienceGroupIds(value: unknown): string[] {
  const audience = readAudience(value);
  if ((audience?.mode !== "restricted" && audience?.mode !== "staff_and_groups") ||
      !Array.isArray(audience.groupIds)) return [];
  return audience.groupIds.filter((id): id is string => typeof id === "string");
}

export function canAccessContent(
  value: unknown,
  user: { trainingRole?: string; groupIds?: string[]; officeIds?: string[] },
  activeGroupIds: ReadonlySet<string>
) {
  const isStaff = user.trainingRole !== "EXTERNAL";
  const audience = readAudience(value);
  if (!value || audience?.mode === "everyone") return isStaff;
  if (audience?.mode === "staff_and_groups" && isStaff) return true;
  if (audience?.mode !== "restricted" && audience?.mode !== "staff_and_groups") return false;
  if (audience.mode === "restricted" && user.trainingRole &&
      Array.isArray(audience.roles) && audience.roles.includes(user.trainingRole)) return true;

  const memberships = new Set([
    ...(user.groupIds ?? []),
    ...(isStaff ? (user.officeIds ?? []).map(officeGroupId) : [])
  ]);
  return audienceGroupIds(audience).some((id) => activeGroupIds.has(id) && memberships.has(id));
}

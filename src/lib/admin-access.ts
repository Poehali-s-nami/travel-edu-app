type AdminProfile = {
  hubAdmin?: unknown;
  active?: unknown;
  archived?: unknown;
  passwordResetRequested?: unknown;
  passwordChangedAt?: unknown;
  claimState?: unknown;
};

export function isDelegatedAdmin(profile: AdminProfile | null | undefined) {
  const changed = profile?.passwordChangedAt;
  return profile?.hubAdmin === true && profile.active === true && profile.archived !== true &&
    profile.passwordResetRequested === false && (profile.claimState ?? "claimed") === "claimed" &&
    (changed instanceof Date ? Number.isFinite(changed.valueOf()) : typeof changed === "string" && Number.isFinite(Date.parse(changed)));
}

// Use only after Firebase has authenticated this exact ID token.
export function isPasswordSession(token: string) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(payload));
    const data = claims as { firebase?: { sign_in_provider?: unknown }; psnImpersonation?: unknown };
    return data.firebase?.sign_in_provider === "password" && data.psnImpersonation !== true;
  } catch {
    return false;
  }
}

export async function readDelegatedAdmin(project: string, serviceToken: string, uid: string, idToken: string) {
  if (!isPasswordSession(idToken) || !/^[\w-]{1,128}$/.test(uid)) return false;
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/accessUsers/${encodeURIComponent(uid)}`, {
    headers: { authorization: "Bearer " + serviceToken }, cache: "no-store",
  });
  if (!response.ok) return false;
  const { fields } = await response.json() as {
    fields?: Record<string, { booleanValue?: boolean; timestampValue?: string; stringValue?: string }>
  };
  return isDelegatedAdmin({
    hubAdmin: fields?.hubAdmin?.booleanValue, active: fields?.active?.booleanValue, archived: fields?.archived?.booleanValue,
    claimState: fields?.claimState?.stringValue, passwordResetRequested: fields?.passwordResetRequested?.booleanValue,
    passwordChangedAt: fields?.passwordChangedAt?.timestampValue,
  });
}

import { useEffect, useState } from "react";
import { hasCurrentAccess } from "./access-expiry";
import type { AccessUser } from "@/types/access-user";

export function useCourseAccessExpired(profile: AccessUser | null) {
  const [now, setNow] = useState(Date.now);
  const deadline = profile?.trainingRole === "EXTERNAL" ? profile.accessExpiresAtMs : undefined;
  useEffect(() => {
    if (!Number.isSafeInteger(deadline)) return;
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const remaining = (deadline ?? 0) - current;
      if (remaining > 0) timer = window.setTimeout(refresh, Math.min(remaining, 2_147_483_647));
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [deadline]);
  return profile ? !hasCurrentAccess(profile, Math.max(now, Date.now())) : false;
}

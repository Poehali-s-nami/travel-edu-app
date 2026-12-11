"use client";

import { useEffect, useState } from "react";
import { videoRequest } from "@/lib/video-client";

export type ProgramSummary = { id: string; title: string; description: string; coverUrl: string; state?: "published" | "draft" | "archived" };
type ProgramList = { status: "loading" | "ready" | "error"; programs: ProgramSummary[] };
const pending: ProgramList = { status: "loading", programs: [] };

export function useProgramCatalog(scope: string | null, adminPreview = false) {
  const [result, setResult] = useState<(ProgramList & { scope: string; attempt: number }) | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!scope) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setResult({ scope, attempt, status: "error", programs: [] });
    }, 10_000);

    void videoRequest<{ programs: ProgramSummary[] }>("/v1/programs", { action: "list", adminPreview }, controller.signal)
      .then(({ programs }) => {
        if (!controller.signal.aborted && Array.isArray(programs)) setResult({ scope, attempt, status: "ready", programs });
        else if (!controller.signal.aborted) throw new Error("Invalid program list");
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ scope, attempt, status: "error", programs: [] });
      })
      .finally(() => window.clearTimeout(timeout));

    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [scope, attempt, adminPreview]);

  return {
    ...((scope && result?.scope === scope && result.attempt === attempt) ? result : pending),
    retry: () => setAttempt((previous) => previous + 1),
  };
}

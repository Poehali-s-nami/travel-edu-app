import { auth } from "@/lib/firebase";
const api = process.env.NEXT_PUBLIC_CONTENT_API_URL?.trim() || "https://api.psnhub.kz/v1/catalog";

async function mediaRequest<T>(
  path: string, body: BodyInit, contentType: string, failure: string, signal?: AbortSignal
): Promise<T> {
  const user = auth?.currentUser;
  if (!user) throw new Error("Войдите в систему.");
  const response = await fetch(new URL(path, api), {
    method: "POST",
    headers: { authorization: `Bearer ${await user.getIdToken()}`, "content-type": contentType },
    cache: "no-store", body, signal
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.message ?? failure);
  return result as T;
}

export function videoRequest<T>(path: string, body: object, signal?: AbortSignal) {
  return mediaRequest<T>(path, JSON.stringify(body), "application/json", "Видеосервис недоступен.", signal);
}

export function uploadCover(file: File, signal: AbortSignal) {
  return mediaRequest<{ url: string }>("/admin/cover-upload", file, "application/octet-stream",
    "Не удалось загрузить обложку.", signal);
}

import { AwsClient } from "aws4fetch";

export interface VideoStorageEnv {
  VIDEO_BUCKET?: string;
  VIDEO_REGION?: string;
  VIDEO_OBJECT_PREFIX?: "staging/";
  VIDEO_HETZNER_ACCESS_KEY?: string;
  VIDEO_HETZNER_SECRET_KEY?: string;
}

export function signVideo(env: VideoStorageEnv, key: string, method: "GET" | "PUT", expiresIn: number, size?: number) {
  return signStorageObject(env, key, method, expiresIn, size === undefined ? undefined : { size, mime: "video/mp4" });
}

export async function signStorageObject(
  env: VideoStorageEnv, key: string, method: "GET" | "PUT" | "HEAD", expiresIn: number, upload?: { size: number; mime: string }
) {
  const { VIDEO_BUCKET: bucket, VIDEO_REGION: region, VIDEO_HETZNER_ACCESS_KEY: accessKeyId, VIDEO_HETZNER_SECRET_KEY: secretAccessKey } = env;
  if (!bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
      !region || !["fsn1", "nbg1", "hel1"].includes(region) || !accessKeyId || !secretAccessKey) return null;

  const prefix = env.VIDEO_OBJECT_PREFIX ?? "";
  if (prefix !== "" && prefix !== "staging/") return null;
  const url = new URL(`https://${bucket}.${region}.your-objectstorage.com/${prefix}${key}`);
  url.searchParams.set("X-Amz-Expires", String(expiresIn));
  if (method === "GET") url.searchParams.set("response-cache-control", "private, no-store");
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region });
  const request = await client.sign(url, {
    method,
    headers: method === "PUT" && upload ? { "content-type": upload.mime, "content-length": String(upload.size) } : undefined,
    aws: { signQuery: true, allHeaders: true }
  });
  return request.url;
}

function parseHttpsUrl(value: string) {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function getGoogleDrivePreviewUrl(value: string) {
  const url = parseHttpsUrl(value);
  if (url?.hostname !== "drive.google.com") return null;
  const id = url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1];
  if (!id) return null;
  const preview = new URL(`/file/d/${id}/preview`, url.origin);
  const resourceKey = url.searchParams.get("resourcekey");
  if (resourceKey) preview.searchParams.set("resourcekey", resourceKey);
  return preview.href;
}

export function getFilePreviewUrl(value: string, format = "") {
  const url = parseHttpsUrl(value);
  if (!url) return undefined;

  const drivePreview = getGoogleDrivePreviewUrl(value);
  if (drivePreview) return drivePreview;

  if (url.hostname === "docs.google.com") {
    if (url.pathname.startsWith("/viewer")) return url.href;
    const document = url.pathname.match(/^\/(document|spreadsheets|presentation)\/d\/([\w-]+)(?:\/|$)/);
    if (document) return `https://docs.google.com/${document[1]}/d/${document[2]}/preview`;
  }
  if (format.toLowerCase().includes("pdf") || url.pathname.toLowerCase().endsWith(".pdf")) return url.href;
  return `https://docs.google.com/viewer?url=${encodeURIComponent(url.href)}&embedded=true`;
}

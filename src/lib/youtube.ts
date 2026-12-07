export function getYouTubeEmbedUrl(url: string) {
  try {
    const parsedUrl = new URL(url);

    if (parsedUrl.hostname.includes("youtu.be")) {
      return `https://www.youtube.com/embed/${parsedUrl.pathname.slice(1)}`;
    }

    const videoId = parsedUrl.searchParams.get("v");
    if (videoId) {
      return `https://www.youtube.com/embed/${videoId}`;
    }

    if (parsedUrl.pathname.includes("/embed/")) {
      return url;
    }
  } catch {
    return url;
  }

  return url;
}

export function withEmbedAutoplay(url: string) {
  try {
    const source = new URL(url);
    const youtube = ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com"].includes(source.hostname) &&
      source.pathname.startsWith("/embed/");
    const vimeo = source.hostname === "player.vimeo.com" && source.pathname.startsWith("/video/");
    if (source.protocol !== "https:" || (!youtube && !vimeo)) return url;
    source.searchParams.set("autoplay", "1");
    return source.href;
  } catch {
    return url;
  }
}

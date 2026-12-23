/** What a pasted YouTube link points at. Only ids are kept, never the pasted address. */
export interface YouTubeLink {
  videoId?: string;
  playlistId?: string;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{12,64}$/;
const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
]);

/** Keeps the well-formed ids, or returns null when there is nothing to play. */
export function youTubeLink(videoId: unknown, playlistId: unknown): YouTubeLink | null {
  const link: YouTubeLink = {};
  // "videoseries" is the path of a playlist embed, though it has the shape of a video id.
  if (typeof videoId === "string" && videoId !== "videoseries" && VIDEO_ID.test(videoId))
    link.videoId = videoId;
  // "Mixes" (RD…) are generated for each listener and cannot be embedded.
  if (typeof playlistId === "string" && PLAYLIST_ID.test(playlistId)) {
    if (!playlistId.startsWith("RD")) link.playlistId = playlistId;
  }
  return link.videoId || link.playlistId ? link : null;
}

/** Reads a video or playlist link, or returns null for anything else. */
export function parseYouTubeLink(value: string): YouTubeLink | null {
  const text = value.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host)) return null;
  const [first = "", second = ""] = url.pathname.split("/").filter(Boolean);
  let videoId: string | null = null;
  if (host === "youtu.be") videoId = first;
  else if (first === "watch") videoId = url.searchParams.get("v");
  else if (["embed", "shorts", "live"].includes(first)) videoId = second;
  return youTubeLink(videoId, url.searchParams.get("list"));
}

/** The privacy-enhanced player for a saved link. It starts playing, so load it on a click. */
export function youTubeEmbedUrl({ videoId, playlistId }: YouTubeLink): string {
  const params = new URLSearchParams({ autoplay: "1", rel: "0" });
  if (playlistId) params.set("list", playlistId);
  return `https://www.youtube-nocookie.com/embed/${videoId ?? "videoseries"}?${params}`;
}

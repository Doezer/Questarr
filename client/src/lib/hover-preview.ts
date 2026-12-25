import { apiRequest, getBearerToken } from "@/lib/queryClient";
import { soundtrackStreamUrl, type SoundtrackTrack } from "@/lib/soundtrack-player";

/**
 * Plays a little of a game's local soundtrack while the mouse rests on its cover. Kept outside
 * React, so that the many cards of a library do not re-render with the players' state.
 */

const DELAY_MS = 800;
const VOLUME = 0.3;
/** As on the server: more loose audio than this is game data, not an album. */
const LOOSE_ALBUM_MAX = 60;
const SOUNDTRACK_FOLDER_RE = /(sound\s*track|\bost\b|\bbgm\b|music|audio)/i;

let allowed = false;
let current: { gameId: string; audio?: HTMLAudioElement; timer: number } | null = null;
const busy = new Set<string>();

export function stopHoverPreview(gameId?: string): void {
  if (!current || (gameId && current.gameId !== gameId)) return;
  window.clearTimeout(current.timer);
  current.audio?.pause();
  current = null;
}

export function setHoverPreviewAllowed(value: boolean): void {
  allowed = value;
  if (!value) stopHoverPreview();
}

/** A player that is playing keeps previews quiet. */
export function setAudioBusy(source: string, playing: boolean): void {
  if (!playing) {
    busy.delete(source);
    return;
  }
  busy.add(source);
  stopHoverPreview();
}

function pickTrack(tracks: SoundtrackTrack[]): SoundtrackTrack | undefined {
  const inSoundtrackFolder = tracks.find((t) =>
    t.folder.split(/[\\/]/).some((part) => SOUNDTRACK_FOLDER_RE.test(part))
  );
  return inSoundtrackFolder ?? (tracks.length <= LOOSE_ALBUM_MAX ? tracks[0] : undefined);
}

export function startHoverPreview(game: { id: string; libraryPath?: string | null }): void {
  stopHoverPreview();
  // A bearer-only session has no cookie for the media request to carry.
  if (!allowed || busy.size > 0 || !game.libraryPath || getBearerToken()) return;
  const preview: NonNullable<typeof current> = {
    gameId: game.id,
    timer: window.setTimeout(async () => {
      try {
        const res = await apiRequest("GET", `/api/games/${game.id}/soundtrack`);
        const track = pickTrack(((await res.json()) as { tracks: SoundtrackTrack[] }).tracks);
        // The pointer may have moved on while the list was loading.
        if (!track || current !== preview) return;
        preview.audio = new Audio(soundtrackStreamUrl(game.id, track.id));
        preview.audio.volume = VOLUME;
        // Browsers refuse sound until the page has been clicked once.
        await preview.audio.play();
      } catch {
        // A preview that cannot play is simply skipped.
      }
    }, DELAY_MS),
  };
  current = preview;
}

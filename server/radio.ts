import { getSoundtrack, musicOnly, type SoundtrackTrack } from "./soundtrack.js";
import { readableGameFolder } from "./soundtrack-routes.js";
import {
  createMusicProvider,
  isConfigured,
  matchAlbum,
  MUSIC_ID_PATTERN,
  readChosenAlbum,
  readMusicServerSettings,
  serverId,
} from "./music-server.js";
import { routesLogger } from "./logger.js";
import type { Game } from "../shared/schema.js";

/** One batch: a few tracks from each of several games, so no single album takes over. */
const BATCH_SIZE = 30;
const TRACKS_PER_GAME = 3;
/** Bounds on the work one batch may cause, whatever the size of the library. */
const MAX_GAMES_TRIED = 80;
const MAX_SERVER_LOOKUPS = 10;

export interface RadioItem {
  source: "local" | "server";
  server?: string;
  gameId: string;
  gameTitle: string;
  coverUrl: string | null;
  track: SoundtrackTrack;
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

async function localTracks(game: Game, userId: string): Promise<SoundtrackTrack[]> {
  try {
    const access = await readableGameFolder(game, userId);
    if (typeof access === "string") return [];
    return musicOnly(await getSoundtrack(access.folder));
  } catch (error) {
    // One unreadable folder must not silence the radio.
    routesLogger.warn({ error, gameId: game.id }, "Radio skipped a game folder");
    return [];
  }
}

/** Looks games up on the music server, giving up for the batch at the first failure. */
async function serverLookup(): Promise<(game: Game) => Promise<RadioItem[]>> {
  const settings = await readMusicServerSettings();
  if (!isConfigured(settings)) return () => Promise.resolve([]);
  const provider = createMusicProvider(settings);
  let left = MAX_SERVER_LOOKUPS;
  return async (game) => {
    if (left <= 0) return [];
    left -= 1;
    try {
      const album =
        (await readChosenAlbum(game.id, settings)) ??
        matchAlbum(game.title, await provider.searchAlbums(game.title));
      if (!album) return [];
      const tracks = await provider.albumTracks(album.id);
      return shuffle(tracks.filter((t) => MUSIC_ID_PATTERN.test(t.id)))
        .slice(0, TRACKS_PER_GAME)
        .map((track) => ({
          ...toItem(game, track),
          source: "server" as const,
          server: serverId(settings),
        }));
    } catch (error) {
      routesLogger.warn({ error }, "Radio could not use the music server");
      left = 0;
      return [];
    }
  };
}

function toItem(game: Game, track: SoundtrackTrack): RadioItem {
  return {
    source: "local",
    gameId: game.id,
    gameTitle: game.title,
    coverUrl: game.coverUrl,
    track,
  };
}

/** A shuffled batch of soundtrack tracks from the given games. */
export async function radioBatch(games: readonly Game[], userId: string): Promise<RadioItem[]> {
  const fromServer = await serverLookup();
  const items: RadioItem[] = [];
  for (const game of shuffle(games).slice(0, MAX_GAMES_TRIED)) {
    if (items.length >= BATCH_SIZE) break;
    const local = await localTracks(game, userId);
    items.push(
      ...(local.length > 0
        ? shuffle(local)
            .slice(0, TRACKS_PER_GAME)
            .map((track) => toItem(game, track))
        : await fromServer(game))
    );
  }
  return shuffle(items);
}

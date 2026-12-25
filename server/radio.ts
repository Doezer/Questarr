import { getSoundtrack, musicOnly, type SoundtrackTrack } from "./soundtrack.js";
import { readableGameFolder } from "./soundtrack-routes.js";
import { withTags } from "./soundtrack-tags.js";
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

async function localTracks(
  game: Game,
  userId: string
): Promise<{ folder: string; tracks: SoundtrackTrack[] }> {
  const nothing = { folder: "", tracks: [] };
  try {
    const access = await readableGameFolder(game, userId);
    if (typeof access === "string") return nothing;
    return { folder: access.folder, tracks: musicOnly(await getSoundtrack(access.folder)) };
  } catch (error) {
    // One unreadable folder must not silence the radio.
    routesLogger.warn({ error, gameId: game.id }, "Radio skipped a game folder");
    return nothing;
  }
}

/** Consecutive failures after which the music server is left alone for the rest of the batch. */
const MAX_SERVER_FAILURES = 2;

/**
 * Looks games up on the music server. `incomplete` reports that some could not be searched, which
 * is not the same as having no music.
 */
async function serverLookup() {
  const state = { incomplete: false };
  const nothing = { state, lookup: () => Promise.resolve([] as RadioItem[]) };
  // Settings that cannot be read must not keep the local tracks off the air.
  const settings = await readMusicServerSettings().catch((error: unknown) => {
    routesLogger.warn({ error }, "Radio could not read the music server settings");
    state.incomplete = true;
    return null;
  });
  if (!settings || !isConfigured(settings)) return nothing;
  const provider = createMusicProvider(settings);
  let left = MAX_SERVER_LOOKUPS;
  let failures = 0;

  /** Whether the server has not been disconnected or replaced since the batch began. */
  const stillCurrent = async () => {
    const now = await readMusicServerSettings();
    return (
      isConfigured(now) &&
      serverId(now) === serverId(settings) &&
      now.username === settings.username &&
      now.secret === settings.secret
    );
  };

  /** Sends a request only while the server it is for is still the configured one. */
  const ask = async <T>(request: () => Promise<T>): Promise<T> => {
    if (!(await stillCurrent())) throw new Error("The music server changed");
    return request();
  };

  /** The remembered album's tracks, or else those of the album matching the title. */
  const albumTracks = async (game: Game) => {
    const chosen = await readChosenAlbum(game.id, settings);
    if (chosen) {
      try {
        const tracks = await ask(() => provider.albumTracks(chosen.id));
        if (tracks.length > 0) return tracks;
      } catch (error) {
        // The album may be gone from the server, so look for it by title.
        state.incomplete = true;
        routesLogger.warn({ error, gameId: game.id }, "Radio could not open a chosen album");
      }
    }
    const match = matchAlbum(game.title, await ask(() => provider.searchAlbums(game.title)));
    return match && match.id !== chosen?.id ? ask(() => provider.albumTracks(match.id)) : [];
  };

  const lookup = async (game: Game): Promise<RadioItem[]> => {
    if (
      left <= 0 ||
      failures >= MAX_SERVER_FAILURES ||
      !(await stillCurrent().catch(() => false))
    ) {
      // A game left unsearched is not a game without music.
      state.incomplete = true;
      return [];
    }
    left -= 1;
    try {
      const tracks = await albumTracks(game);
      // Tracks from a server replaced during the request could no longer be streamed.
      if (!(await stillCurrent().catch(() => false))) {
        state.incomplete = true;
        return [];
      }
      failures = 0;
      return shuffle(tracks.filter((t) => MUSIC_ID_PATTERN.test(t.id)))
        .slice(0, TRACKS_PER_GAME)
        .map((track) => ({
          ...toItem(game, track),
          source: "server" as const,
          server: serverId(settings),
        }));
    } catch (error) {
      routesLogger.warn({ error }, "Radio could not use the music server");
      state.incomplete = true;
      failures += 1;
      return [];
    }
  };

  return { state, lookup };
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
export async function radioBatch(games: readonly Game[], userId: string) {
  const server = await serverLookup();
  const items: RadioItem[] = [];
  for (const game of shuffle(games).slice(0, MAX_GAMES_TRIED)) {
    if (items.length >= BATCH_SIZE) break;
    const { folder, tracks } = await localTracks(game, userId);
    let found: RadioItem[];
    if (tracks.length > 0) {
      // Tags are read only for the few tracks picked, not for every album tried.
      const picked = shuffle(tracks).slice(0, TRACKS_PER_GAME);
      const tagged = await withTags(game.id, folder, picked, { complete: false });
      found = tagged.map((track) => toItem(game, track));
    } else {
      found = await server.lookup(game);
    }
    items.push(...found.slice(0, BATCH_SIZE - items.length));
  }
  return { items: shuffle(items), incomplete: server.state.incomplete };
}

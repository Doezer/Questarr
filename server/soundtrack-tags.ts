import { and, eq, inArray, sql } from "drizzle-orm";
import fs from "fs-extra";
import path from "node:path";
import { parseFile } from "music-metadata";
import { db } from "./db.js";
import { gameSoundtrackTracks } from "../shared/schema.js";
import { routesLogger } from "./logger.js";
import { decodeTrackId, type SoundtrackTrack } from "./soundtrack.js";

/** Files read at once, so a large album does not open hundreds of descriptors. */
const CONCURRENCY = 8;
const MAX_TAG_LENGTH = 300;
const DELETE_CHUNK = 500;

type StoredTrack = typeof gameSoundtrackTracks.$inferSelect;
type Tags = Pick<StoredTrack, "title" | "artist" | "album" | "discNo" | "trackNo">;

const NO_TAGS: Tags = { title: null, artist: null, album: null, discNo: null, trackNo: null };

const text = (value: string | undefined) => value?.trim().slice(0, MAX_TAG_LENGTH) || null;

async function readTags(file: string): Promise<Tags> {
  try {
    const { common } = await parseFile(file, { skipCovers: true, duration: false });
    return {
      title: text(common.title),
      artist: text(common.artist),
      album: text(common.album),
      discNo: common.disk.no ?? null,
      trackNo: common.track.no ?? null,
    };
  } catch {
    // A file with damaged or unknown tags keeps the name taken from its file name.
    return NO_TAGS;
  }
}

/** The stored row for a track, reading the file again only when it changed. */
async function refresh(
  gameId: string,
  root: string,
  relative: string,
  stored: StoredTrack | undefined
): Promise<StoredTrack | null> {
  const file = path.join(root, relative);
  // lstat, as the scan does: a file swapped for a link since then is not read.
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile()) return null;
  const modifiedAt = new Date(Math.floor(stat.mtimeMs));
  if (stored && stored.size === stat.size && stored.modifiedAt.getTime() === modifiedAt.getTime()) {
    return stored;
  }
  const row = { gameId, path: relative, size: stat.size, modifiedAt, ...(await readTags(file)) };
  await db
    .insert(gameSoundtrackTracks)
    .values(row)
    .onConflictDoUpdate({
      target: [gameSoundtrackTracks.gameId, gameSoundtrackTracks.path],
      set: {
        size: sql`excluded.size`,
        modifiedAt: sql`excluded.modified_at`,
        title: sql`excluded.title`,
        artist: sql`excluded.artist`,
        album: sql`excluded.album`,
        discNo: sql`excluded.disc_no`,
        trackNo: sql`excluded.track_no`,
      },
    });
  return row;
}

async function forget(gameId: string, paths: string[]) {
  for (let i = 0; i < paths.length; i += DELETE_CHUNK) {
    await db
      .delete(gameSoundtrackTracks)
      .where(
        and(
          eq(gameSoundtrackTracks.gameId, gameId),
          inArray(gameSoundtrackTracks.path, paths.slice(i, i + DELETE_CHUNK))
        )
      );
  }
}

/** Puts each folder in disc and track order, when every one of its files says where it goes. */
function inAlbumOrder(entries: { track: SoundtrackTrack; row: StoredTrack | null }[]) {
  const folders = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = folders.get(entry.track.folder);
    if (list) list.push(entry);
    else folders.set(entry.track.folder, [entry]);
  }
  return [...folders.values()].flatMap((list) => {
    if (list.every((e) => e.row?.trackNo != null)) {
      list.sort(
        (a, b) =>
          (a.row?.discNo ?? 1) - (b.row?.discNo ?? 1) ||
          (a.row?.trackNo ?? 0) - (b.row?.trackNo ?? 0)
      );
    }
    return list.map((e) => e.track);
  });
}

/**
 * Adds embedded tags (title, artist, album) to scanned tracks and keeps them in the database.
 * `complete` says these are all of the game's tracks, so rows for other files can go. Tags are an
 * extra: if they cannot be read or stored, the tracks come back as scanned.
 */
export async function withTags(
  gameId: string,
  folder: string,
  tracks: SoundtrackTrack[],
  { complete }: { complete: boolean }
): Promise<SoundtrackTrack[]> {
  try {
    const rows: StoredTrack[] = await db
      .select()
      .from(gameSoundtrackTracks)
      .where(eq(gameSoundtrackTracks.gameId, gameId));
    const stored = new Map(rows.map((row) => [row.path, row]));
    const root = path.resolve(folder);
    const entries: { track: SoundtrackTrack; row: StoredTrack | null }[] = [];
    for (let i = 0; i < tracks.length; i += CONCURRENCY) {
      entries.push(
        ...(await Promise.all(
          tracks.slice(i, i + CONCURRENCY).map(async (track) => {
            const relative = decodeTrackId(track.id);
            const row = relative
              ? await refresh(gameId, root, relative, stored.get(relative))
              : null;
            const tagged: SoundtrackTrack = {
              ...track,
              ...(row?.title ? { title: row.title } : {}),
              ...(row?.artist ? { artist: row.artist } : {}),
              ...(row?.album ? { album: row.album } : {}),
            };
            return { track: tagged, row };
          })
        ))
      );
    }
    if (complete) {
      const present = new Set(tracks.map((t) => decodeTrackId(t.id)));
      await forget(
        gameId,
        rows.map((row) => row.path).filter((p) => !present.has(p))
      );
    }
    return inAlbumOrder(entries);
  } catch (error) {
    routesLogger.warn({ error, gameId }, "Could not read or store soundtrack tags");
    return tracks;
  }
}

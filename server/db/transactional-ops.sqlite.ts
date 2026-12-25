import { randomUUID } from "crypto";
import { and, count, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "../db.js";
import {
  EDITABLE_PLAY_SESSION_SOURCES,
  apiKeys,
  gamePlaySessions,
  games,
  hardwareProfiles,
  indexers,
  platformMappings,
  systemConfig,
  users,
} from "../../shared/schema.js";
import { encryptCredentialSync } from "../credential-crypto.js";
import {
  validateIndexerInput,
  buildIndexerUpdate,
  buildNewIndexer,
  formatSyncFailure,
  PlaySessionsChangedError,
} from "./transactional-ops.shared.js";
import type {
  GamePlaySession,
  ApiKeyPublic,
  NewApiKeyInput,
  Game,
  Indexer,
  InsertPlatformMapping,
  InsertUser,
  User,
  HardwareProfile,
} from "../../shared/schema.js";
import type {
  ExpectedPlaySession,
  PlaySessionReplacement,
  SyncIndexersResult,
  DefaultProfileChange,
} from "./transactional-ops.js";

/**
 * SQLite implementations, moved verbatim from DatabaseStorage.
 *
 * better-sqlite3 transactions are synchronous: the callback returns a value
 * directly and statements are executed with .all()/.run(). See
 * ./transactional-ops.ts for why this is not shared with Postgres.
 */

export async function seedPlatformMappingsIfEmpty(
  mappings: InsertPlatformMapping[]
): Promise<{ seeded: boolean; count: number }> {
  return db.transaction((tx) => {
    // A bare count() aggregate with no GROUP BY always returns exactly one
    // row, even over an empty table, so these destructures can't come up
    // short -- the `!` documents that guarantee rather than working around it.
    const [existing] = tx.select({ count: count() }).from(platformMappings).all();
    if (existing!.count > 0) {
      return { seeded: false, count: existing!.count };
    }

    for (const mapping of mappings) {
      tx.insert(platformMappings)
        .values({ ...mapping, id: randomUUID() })
        .run();
    }

    const [seeded] = tx.select({ count: count() }).from(platformMappings).all();
    return { seeded: true, count: seeded!.count };
  });
}

export async function registerSetupUser(insertUser: InsertUser): Promise<User> {
  return db.transaction((tx) => {
    const [result] = tx.select({ count: count() }).from(users).all();

    if (result!.count > 0) {
      throw new Error("Setup already completed");
    }

    // Manually generate UUID for SQLite
    const id = randomUUID();
    // A single-row insert's .returning() always yields exactly one row.
    const [user] = tx
      .insert(users)
      .values({ ...insertUser, id, steamId64: null })
      .returning()
      .all();
    return user!;
  });
}

export async function updateGamesBatch(
  updates: { id: string; data: Partial<Game> }[]
): Promise<void> {
  db.transaction((tx) => {
    for (const update of updates) {
      tx.update(games).set(update.data).where(eq(games.id, update.id)).run();
    }
  });
}

export async function setSystemConfigBatch(
  entries: { key: string; value: string }[]
): Promise<void> {
  db.transaction((tx) => {
    for (const { key, value } of entries) {
      tx.insert(systemConfig)
        .values({ key, value })
        .onConflictDoUpdate({
          target: systemConfig.key,
          set: { value, updatedAt: new Date() },
        })
        .run();
    }
  });
}

export async function syncIndexers(
  indexersToSync: Partial<Indexer>[],
  encryptionKey: Buffer
): Promise<SyncIndexersResult> {
  const results: SyncIndexersResult = {
    added: 0,
    updated: 0,
    failed: 0,
    errors: [],
  };

  db.transaction((tx) => {
    // Fetch all existing indexers within the transaction to compare against
    const existingIndexers = tx.select().from(indexers).all();
    const existingMap = new Map(existingIndexers.map((i) => [i.url, i]));

    for (const idx of indexersToSync) {
      try {
        const invalid = validateIndexerInput(idx);
        if (invalid) {
          results.failed++;
          results.errors.push(invalid);
          continue;
        }

        const existing = existingMap.get(idx.url as string);
        const encryptedApiKey = encryptCredentialSync(idx.apiKey as string, encryptionKey);

        if (existing) {
          tx.update(indexers)
            .set(buildIndexerUpdate(idx, encryptedApiKey))
            .where(eq(indexers.id, existing.id))
            .run();
          results.updated++;
        } else {
          tx.insert(indexers)
            .values(buildNewIndexer(idx, encryptedApiKey, randomUUID()))
            .run();
          results.added++;
        }
      } catch (error) {
        results.failed++;
        results.errors.push(formatSyncFailure(idx, error));
      }
    }
  });

  return results;
}

export async function addApiKey(key: NewApiKeyInput, maxKeys: number): Promise<ApiKeyPublic> {
  // Counting and inserting inside one transaction closes the race two
  // concurrent requests would otherwise have around the cap: without it,
  // both could read the same under-limit count before either insert lands.
  return db.transaction((tx) => {
    const [keyCountRow] = tx
      .select({ count: count() })
      .from(apiKeys)
      .where(eq(apiKeys.userId, key.userId))
      .all();
    const existingKeys = keyCountRow!.count;

    if (existingKeys >= maxKeys) {
      throw new Error("API key limit reached");
    }

    // A single-row insert's .returning() always yields exactly one row.
    const [created] = tx
      .insert(apiKeys)
      .values({ ...key, id: randomUUID() })
      .returning({
        id: apiKeys.id,
        userId: apiKeys.userId,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        scope: apiKeys.scope,
        expiresAt: apiKeys.expiresAt,
      })
      .all();
    return created!;
  });
}

export async function replaceGamePlaySessions(
  userId: string,
  gameId: string,
  expected: ExpectedPlaySession[],
  replacements: PlaySessionReplacement[]
): Promise<GamePlaySession[] | undefined> {
  try {
    return db.transaction((tx) => {
      const removed = tx
        .delete(gamePlaySessions)
        .where(
          and(
            or(
              ...expected.map((e) =>
                and(
                  eq(gamePlaySessions.id, e.id),
                  eq(gamePlaySessions.startedAt, e.startedAt),
                  eq(gamePlaySessions.endedAt, e.endedAt)
                )
              )
            ),
            eq(gamePlaySessions.gameId, gameId),
            eq(gamePlaySessions.userId, userId),
            inArray(gamePlaySessions.source, [...EDITABLE_PLAY_SESSION_SOURCES]),
            isNotNull(gamePlaySessions.endedAt)
          )
        )
        .returning({ id: gamePlaySessions.id })
        .all();
      if (removed.length !== new Set(expected.map((e) => e.id)).size)
        throw new PlaySessionsChangedError();
      return replacements.map((r) =>
        tx
          .insert(gamePlaySessions)
          .values({ id: randomUUID(), gameId, userId, ...r })
          .returning()
          .get()
      );
    });
  } catch (error) {
    if (error instanceof PlaySessionsChangedError) return undefined;
    throw error;
  }
}

export async function saveDefaultHardwareProfile(
  userId: string,
  id: string,
  change: DefaultProfileChange
): Promise<HardwareProfile | undefined> {
  // SQLite serializes writers, so the transaction needs no explicit lock.
  return db.transaction((tx) => {
    const own = and(eq(hardwareProfiles.id, id), eq(hardwareProfiles.userId, userId));
    const now = new Date();
    const saved =
      "insert" in change
        ? tx
            .insert(hardwareProfiles)
            .values({
              ...change.insert,
              id,
              userId,
              isDefaultFilter: true,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get()
        : tx
            .update(hardwareProfiles)
            .set({ ...change.update, isDefaultFilter: true, updatedAt: now })
            .where(own)
            .returning()
            .get();
    if (!saved) return undefined;
    tx.update(hardwareProfiles)
      .set({ isDefaultFilter: false })
      .where(and(eq(hardwareProfiles.userId, userId), ne(hardwareProfiles.id, id)))
      .run();
    return saved;
  });
}

/** SQLite has one writer at a time, so a single statement is enough here. */
export async function linkUnclaimedSteamAppId(
  id: string,
  igdbId: number | null,
  steamAppId: number
): Promise<Game | undefined> {
  const [linked] = await db
    .update(games)
    .set({ steamAppId })
    .where(
      and(
        eq(games.id, id),
        igdbId === null ? isNull(games.igdbId) : eq(games.igdbId, igdbId),
        isNull(games.steamAppId),
        sql`NOT EXISTS (SELECT 1 FROM games AS claimed WHERE claimed.user_id = ${games.userId} AND claimed.steam_appid = ${steamAppId})`
      )
    )
    .returning();
  return linked;
}

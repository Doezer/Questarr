import { randomUUID } from "crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Concurrent links need separate connections, which PGlite does not have, so this runs against a
 * real server. Set TEST_POSTGRES_URL to one where the user may create databases; CI does.
 */
const serverUrl = process.env.TEST_POSTGRES_URL;

describe.skipIf(!serverUrl)("linkSteamAppId on a Postgres server", () => {
  const database = `questarr_test_${randomUUID().replaceAll("-", "")}`;
  let storage: typeof import("../storage.js").storage;
  let closeDatabase: () => Promise<void>;

  const admin = async (statement: string) => {
    const client = new pg.Client({ connectionString: serverUrl });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${database}`);
    const url = new URL(serverUrl!);
    url.pathname = `/${database}`;
    vi.stubEnv("DB_DIALECT", "postgres");
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("QUESTARR_DB_DRIVER", "node-postgres");
    vi.resetModules();
    ({ closeDatabase } = await import("../db.js"));
    const { runMigrations } = await import("../migrate.js");
    await runMigrations();
    ({ storage } = await import("../storage.js"));
  });

  afterAll(async () => {
    await closeDatabase?.();
    await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    vi.unstubAllEnvs();
  });

  it("gives one id to one game when two links arrive at once", async () => {
    const { id: userId } = await storage.registerSetupUser({
      username: "owner",
      passwordHash: "hash",
    });

    // The overlap is a matter of timing, so it gets many chances to happen.
    for (let steamAppId = 1; steamAppId <= 50; steamAppId++) {
      const games = [
        await storage.addGame({ userId, title: `A${steamAppId}`, status: "owned" }),
        await storage.addGame({ userId, title: `B${steamAppId}`, status: "owned" }),
      ];
      const linked = await Promise.all(
        games.map((game) =>
          storage.linkSteamAppId(game.id, null, steamAppId, { unclaimedOnly: true })
        )
      );
      expect(linked.filter(Boolean)).toHaveLength(1);
    }
  });
});

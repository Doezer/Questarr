import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

describe.each(activeTestDialects())("linkSteamAppId (%s)", (dialect) => {
  let ctx: TestDb;
  let userId: string;
  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    ({ id: userId } = await ctx.storage.registerSetupUser({
      username: "owner",
      passwordHash: "hash",
    }));
  });
  afterAll(async () => {
    await ctx?.teardown();
  });

  it("writes only while the game has no Steam id and is still the same IGDB game", async () => {
    const { id } = await ctx.storage.addGame({
      userId,
      igdbId: 7,
      title: "Hades",
      status: "owned",
    });
    expect(await ctx.storage.linkSteamAppId(id, 8, 10)).toBeUndefined();
    expect(await ctx.storage.linkSteamAppId(id, 7, 10)).toMatchObject({ steamAppId: 10 });
    expect(await ctx.storage.linkSteamAppId(id, 7, 20)).toBeUndefined();
    expect(await ctx.storage.getGame(id)).toMatchObject({ steamAppId: 10 });
  });

  it("links a game without an IGDB id when none is expected", async () => {
    const { id } = await ctx.storage.addGame({ userId, title: "Indie", status: "owned" });
    expect(await ctx.storage.linkSteamAppId(id, 7, 30)).toBeUndefined();
    expect(await ctx.storage.linkSteamAppId(id, null, 30)).toMatchObject({ steamAppId: 30 });
  });

  it("with unclaimedOnly, gives one id to one game of a user", async () => {
    const first = await ctx.storage.addGame({ userId, title: "One", status: "owned" });
    const second = await ctx.storage.addGame({ userId, title: "Two", status: "owned" });
    const only = { unclaimedOnly: true };
    expect(await ctx.storage.linkSteamAppId(first.id, null, 40, only)).toMatchObject({
      steamAppId: 40,
    });
    expect(await ctx.storage.linkSteamAppId(second.id, null, 40, only)).toBeUndefined();
  });
});

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

/** An MP3 that is nothing but an ID3v2.3 tag, enough for a tag reader. */
function taggedMp3(tags: Record<string, string>): Buffer {
  const frames = Buffer.concat(
    Object.entries(tags).map(([id, value]) => {
      const body = Buffer.concat([Buffer.from([0]), Buffer.from(value, "latin1")]);
      const header = Buffer.alloc(10);
      header.write(id, "latin1");
      header.writeUInt32BE(body.length, 4);
      return Buffer.concat([header, body]);
    })
  );
  // The tag size is "synchsafe": seven bits per byte.
  const size = [21, 14, 7, 0].map((shift) => (frames.length >> shift) & 0x7f);
  return Buffer.concat([Buffer.from("ID3"), Buffer.from([3, 0, 0, ...size]), frames]);
}

describe.each(activeTestDialects())("soundtrack tags on %s", (dialect) => {
  let ctx: TestDb;
  let gameId: string;
  let dir: string;
  let scan: typeof import("../soundtrack.js").scanSoundtrack;
  let withTags: typeof import("../soundtrack-tags.js").withTags;
  let stored: () => Promise<{ path: string; title: string | null }[]>;

  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    ({ scanSoundtrack: scan } = await import("../soundtrack.js"));
    ({ withTags } = await import("../soundtrack-tags.js"));
    const { db } = await import("../db.js");
    const { gameSoundtrackTracks } = await import("../db/tables.js");
    stored = async () => db.select().from(gameSoundtrackTracks);
    const user = await ctx.storage.registerSetupUser({ username: "alice", passwordHash: "h" });
    const game = await ctx.storage.addGame({ userId: user.id, title: "Hades", status: "owned" });
    gameId = game.id;
  }, 60_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "tags-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const list = async () => withTags(gameId, dir, await scan(dir), { complete: true });

  it("uses the tags, in the order of their track numbers", async () => {
    await fs.writeFile(
      path.join(dir, "a.mp3"),
      taggedMp3({ TIT2: "Second", TPE1: "Darren", TALB: "OST", TRCK: "2" })
    );
    await fs.writeFile(path.join(dir, "b.mp3"), taggedMp3({ TIT2: "First", TRCK: "1" }));

    const tracks = await list();

    expect(tracks.map((t) => t.title)).toEqual(["First", "Second"]);
    expect(tracks[1]).toMatchObject({ artist: "Darren", album: "OST" });
    expect((await stored()).map((row) => row.title).sort()).toEqual(["First", "Second"]);
  });

  it("reads a changed file again and forgets a removed one", async () => {
    const file = path.join(dir, "a.mp3");
    await fs.writeFile(file, taggedMp3({ TIT2: "Old" }));
    await fs.writeFile(path.join(dir, "b.mp3"), "not audio");
    expect((await list()).map((t) => t.title)).toEqual(["Old", "b"]);

    await fs.writeFile(file, taggedMp3({ TIT2: "Much newer" }));
    await fs.rm(path.join(dir, "b.mp3"));

    expect((await list()).map((t) => t.title)).toEqual(["Much newer"]);
    expect((await stored()).map((row) => row.path)).toEqual(["a.mp3"]);
  });

  it("keeps other rows when given only some of the tracks", async () => {
    await fs.writeFile(path.join(dir, "a.mp3"), taggedMp3({ TIT2: "A" }));
    await fs.writeFile(path.join(dir, "b.mp3"), taggedMp3({ TIT2: "B" }));
    await list();

    await withTags(gameId, dir, (await scan(dir)).slice(0, 1), { complete: false });

    expect(await stored()).toHaveLength(2);
  });

  it("returns the scanned names when they cannot be stored", async () => {
    await fs.writeFile(path.join(dir, "a.mp3"), taggedMp3({ TIT2: "A" }));

    const tracks = await withTags("no-such-game", dir, await scan(dir), { complete: true });

    expect(tracks.map((t) => t.title)).toEqual(["a"]);
  });

  it("does not read through a folder swapped for a link after the listing", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "outside-"));
    try {
      await fs.writeFile(path.join(outside, "a.mp3"), taggedMp3({ TIT2: "Outside" }));
      await fs.mkdir(path.join(dir, "OST"));
      await fs.writeFile(path.join(dir, "OST", "a.mp3"), taggedMp3({ TIT2: "Inside" }));
      const tracks = await scan(dir);
      await fs.rm(path.join(dir, "OST"), { recursive: true });
      await fs.symlink(outside, path.join(dir, "OST"));

      const result = await withTags(gameId, dir, tracks, { complete: true });

      expect(result.map((t) => t.title)).toEqual(tracks.map((t) => t.title));
      expect((await stored()).map((row) => row.title)).not.toContain("Outside");
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === "linux")(
    "refuses a file when Linux cannot say which file was opened",
    async () => {
      await fs.writeFile(path.join(dir, "a.mp3"), taggedMp3({ TIT2: "Inside" }));
      const spy = vi.spyOn(fs, "readlink").mockRejectedValueOnce(new Error("no /proc"));
      const { openTrack } = await import("../soundtrack.js");

      expect(await openTrack(path.join(dir, "a.mp3"), dir)).toBeNull();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    }
  );

  // Only Linux can say which file a descriptor holds.
  it.runIf(process.platform === "linux")(
    "refuses a file opened through a folder swapped just before the open",
    async () => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), "outside-"));
      const open = fs.open;
      try {
        await fs.writeFile(path.join(outside, "a.mp3"), taggedMp3({ TIT2: "Outside" }));
        await fs.mkdir(path.join(dir, "OST"));
        await fs.writeFile(path.join(dir, "OST", "a.mp3"), taggedMp3({ TIT2: "Inside" }));
        const spy = vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
          await fs.rm(path.join(dir, "OST"), { recursive: true });
          await fs.symlink(outside, path.join(dir, "OST"));
          return open(...args);
        });
        const { openTrack } = await import("../soundtrack.js");

        expect(await openTrack(path.join(dir, "OST", "a.mp3"), dir)).toBeNull();
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    }
  );
});

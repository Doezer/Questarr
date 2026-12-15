import { describe, it, expect } from "vitest";
import {
  extractInfoHashes,
  findGrabbedRelease,
  grabbedState,
  versionMarker,
} from "../release-markers";

const HASH = "21E6994EC05175DD0B48AED6F64ED7F63C75ED57";
const V2_DIGEST = "8A1F".repeat(16);

describe("extractInfoHashes", () => {
  it("reads the hex or base32 v1 hash of a magnet link, as upper-case hex", () => {
    expect(extractInfoHashes(`magnet:?xt=urn:btih:${HASH.toLowerCase()}&dn=Game`)).toEqual([HASH]);
    expect(
      extractInfoHashes("magnet:?dn=Game&xt=urn:btih:ehtjstwakf252c2iv3lpmtwx6y6hl3kx")
    ).toEqual([HASH]);
  });

  it("reads the v2 digest, also cut to the 40 characters qBittorrent uses as its id", () => {
    expect(extractInfoHashes(`magnet:?xt=urn:btmh:1220${V2_DIGEST.toLowerCase()}&dn=Game`)).toEqual(
      [V2_DIGEST, V2_DIGEST.slice(0, 40)]
    );
  });

  it("reads both hashes of a hybrid magnet", () => {
    expect(
      extractInfoHashes(`magnet:?xt=urn:btih:${HASH}&xt=urn:btmh:1220${V2_DIGEST}&dn=Game`)
    ).toEqual([HASH, V2_DIGEST, V2_DIGEST.slice(0, 40)]);
  });

  it("is empty without a magnet hash", () => {
    expect(extractInfoHashes("https://indexer.example/download/123.torrent")).toEqual([]);
    expect(extractInfoHashes("magnet:?xt=urn:btih:tooshort")).toEqual([]);
    expect(extractInfoHashes(undefined)).toEqual([]);
  });
});

describe("findGrabbedRelease", () => {
  const tracked = [
    { downloadTitle: "Game.v1.0-GROUP", downloadHash: HASH, status: "imported" },
    { downloadTitle: "Game.Update.v1.1-GROUP", downloadHash: "nzb-1", status: "downloading" },
  ];

  it("matches by torrent hash, whatever the title", () => {
    const release = { title: "Game v1.0 [renamed]", link: `magnet:?xt=urn:btih:${HASH}` };
    expect(findGrabbedRelease(release, tracked)?.status).toBe("imported");
  });

  it("matches by title, ignoring case and surrounding spaces", () => {
    const release = { title: " game.update.v1.1-group ", link: "https://indexer.example/1.nzb" };
    expect(findGrabbedRelease(release, tracked)?.status).toBe("downloading");
  });

  it("matches a base32 magnet hash with the hex hash the client reports", () => {
    const release = {
      title: "Game v1.0 [renamed]",
      link: "magnet:?xt=urn:btih:EHTJSTWAKF252C2IV3LPMTWX6Y6HL3KX&dn=Game",
    };
    expect(findGrabbedRelease(release, tracked)?.status).toBe("imported");
  });

  it.each([
    ["the full v2 digest", V2_DIGEST.toLowerCase()],
    ["the v2 digest cut to 40 characters", V2_DIGEST.slice(0, 40).toLowerCase()],
  ])("matches a v2 magnet tracked under %s", (_, downloadHash) => {
    const release = {
      title: "Game v2.0 [renamed]",
      link: `magnet:?xt=urn:btmh:1220${V2_DIGEST}&dn=Game`,
    };
    const v2Tracked = [{ downloadTitle: "Game.v2.0-GROUP", downloadHash, status: "completed" }];
    expect(findGrabbedRelease(release, v2Tracked)?.status).toBe("completed");
  });

  it("does not match a torrent with the same title but another hash", () => {
    const other = "B".repeat(40);
    const release = { title: "Game.v1.0-GROUP", link: `magnet:?xt=urn:btih:${other}` };
    expect(findGrabbedRelease(release, tracked)).toBeNull();
  });

  it("falls back to the title when the tracked download has no torrent hash", () => {
    const release = {
      title: "Game.Update.v1.1-GROUP",
      link: `magnet:?xt=urn:btih:${"C".repeat(40)}&dn=Game.Update`,
    };
    expect(findGrabbedRelease(release, tracked)?.status).toBe("downloading");
  });

  it("is null for a release that was never grabbed", () => {
    const release = { title: "Game.v1.2-GROUP", link: "https://indexer.example/2.nzb" };
    expect(findGrabbedRelease(release, tracked)).toBeNull();
  });

  it("prefers the most advanced state when a release was grabbed twice", () => {
    const twice = [
      { downloadTitle: "Game.v1.0-GROUP", downloadHash: "a", status: "failed" },
      { downloadTitle: "Game.v1.0-GROUP", downloadHash: "b", status: "completed" },
      { downloadTitle: "Game.v1.0-GROUP", downloadHash: "c", status: "failed" },
    ];
    const release = { title: "Game.v1.0-GROUP", link: "https://indexer.example/3.nzb" };
    expect(findGrabbedRelease(release, twice)?.status).toBe("completed");
  });
});

describe("grabbedState", () => {
  it.each([
    ["completed", "downloaded"],
    ["imported", "downloaded"],
    ["downloading", "downloading"],
    ["paused", "downloading"],
    ["failed", "aborted"],
    ["manual_review_required", "grabbed"],
  ])("reads %s as %s", (status, expected) => {
    expect(grabbedState(status)).toBe(expected);
  });
});

describe("versionMarker", () => {
  it("is null when no version is installed", () => {
    expect(versionMarker("Game.v2.0-GROUP", null)).toBeNull();
    expect(versionMarker("Game.v2.0-GROUP", "latest")).toBeNull();
  });

  it("marks a full game or update with a newer version", () => {
    expect(versionMarker("Game.v2.0-GROUP", "v1.5")).toBe("newer");
    expect(versionMarker("Game.Update.v1.6-GROUP", "v1.5")).toBe("newer");
  });

  it("does not mark an equal or older version", () => {
    expect(versionMarker("Game.v1.5-GROUP", "v1.5")).toBeNull();
    expect(versionMarker("Game.Update.v1.4-GROUP", "v1.5")).toBeNull();
  });

  it("marks an update whose version can't be read as maybe newer", () => {
    expect(versionMarker("Game.Update-GROUP", "v1.5")).toBe("maybe_newer");
    expect(versionMarker("Game.v1.5.Hotfix.Update-GROUP", "v1.5")).toBe("maybe_newer");
  });

  it("leaves unversioned full games and DLC alone", () => {
    expect(versionMarker("Game-GROUP", "v1.5")).toBeNull();
    expect(versionMarker("Game.Season.Pass.DLC.v9.0-GROUP", "v1.5")).toBeNull();
  });
});

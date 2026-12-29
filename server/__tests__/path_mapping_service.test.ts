import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { PathMappingService } from "../services/PathMappingService.js";

describe("PathMappingService", () => {
  const storage = {
    getPathMappings: vi.fn(),
    addPathMapping: vi.fn(),
    updatePathMapping: vi.fn(),
    removePathMapping: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes through CRUD mapping methods", async () => {
    const mapping = {
      id: "m1",
      remotePath: "/downloads",
      localPath: "/data/downloads",
      remoteHost: null,
    };
    storage.getPathMappings.mockResolvedValue([mapping]);
    storage.addPathMapping.mockResolvedValue(mapping);
    storage.updatePathMapping.mockResolvedValue({ ...mapping, localPath: "/new" });
    storage.removePathMapping.mockResolvedValue(true);

    const service = new PathMappingService(storage as never);

    await expect(service.getAllMappings()).resolves.toEqual([mapping]);
    await expect(service.addMapping(mapping)).resolves.toEqual(mapping);
    await expect(service.updateMapping("m1", { localPath: "/new" })).resolves.toEqual({
      ...mapping,
      localPath: "/new",
    });
    await expect(service.removeMapping("m1")).resolves.toBe(true);
  });

  it("getConfiguredRoots returns deduplicated, resolved local paths", async () => {
    storage.getPathMappings.mockResolvedValue([
      { id: "a", remotePath: "/downloads", localPath: "/data/downloads", remoteHost: null },
      { id: "b", remotePath: "/other", localPath: "/data/downloads", remoteHost: "nas.local" },
      { id: "c", remotePath: "/incoming", localPath: "/data/incoming", remoteHost: null },
    ]);

    const service = new PathMappingService(storage as never);
    const roots = await service.getConfiguredRoots();

    expect(roots).toEqual([path.resolve("/data/downloads"), path.resolve("/data/incoming")]);
  });

  it("getConfiguredRoots returns an empty list when no mappings are configured", async () => {
    storage.getPathMappings.mockResolvedValue([]);

    const service = new PathMappingService(storage as never);

    await expect(service.getConfiguredRoots()).resolves.toEqual([]);
  });

  it("translates path using longest prefix match", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "base",
        remotePath: "/downloads",
        localPath: "C:/data/downloads",
        remoteHost: null,
      },
      {
        id: "nested",
        remotePath: "/downloads/incoming",
        localPath: "C:/data/incoming",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    const translated = await service.translatePath("/downloads/incoming/game/file.rom");

    expect(translated).toMatch(/data[\\/]incoming[\\/]game[\\/]file\.rom$/);
  });

  it("applies host-specific mapping when host matches", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "generic",
        remotePath: "/downloads",
        localPath: "/data/generic",
        remoteHost: null,
      },
      {
        id: "hosted",
        remotePath: "/downloads/special",
        localPath: "/data/hosted",
        remoteHost: "qbittorrent.local",
      },
    ]);

    const service = new PathMappingService(storage as never);

    await expect(
      service.translatePath("/downloads/special/a.bin", "qbittorrent.local")
    ).resolves.toMatch(/data[\\/]hosted[\\/]a\.bin$/);
    await expect(service.translatePath("/downloads/a.bin", "other.local")).resolves.toMatch(
      /data[\\/]generic[\\/]a\.bin$/
    );
  });

  it("returns original path when no mapping matches", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "m1",
        remotePath: "/downloads",
        localPath: "/data/downloads",
        remoteHost: "qbittorrent.local",
      },
    ]);

    const service = new PathMappingService(storage as never);
    await expect(service.translatePath("/other/path/file.iso", "other.local")).resolves.toBe(
      "/other/path/file.iso"
    );
  });

  it("falls through to generic match when remoteHost does not match any host-specific mapping", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "nas",
        remotePath: "/downloads",
        localPath: "/nas/data",
        remoteHost: "nas.local",
      },
      {
        id: "generic",
        remotePath: "/downloads",
        localPath: "/generic/data",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    // "other.host" does not match "nas.local", so only the generic mapping is a candidate
    const result = await service.translatePath("/downloads/file.rom", "other.host");
    expect(result).toMatch(/generic[\\/]data[\\/]file\.rom$/);
  });

  it("returns path unchanged when remoteHost matches no mapping and no generic mapping exists", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "nas",
        remotePath: "/downloads",
        localPath: "/nas/data",
        remoteHost: "nas.local",
      },
    ]);

    const service = new PathMappingService(storage as never);
    // "other.host" does not match "nas.local" and there is no generic mapping
    await expect(service.translatePath("/downloads/file.rom", "other.host")).resolves.toBe(
      "/downloads/file.rom"
    );
  });

  it("translates path with trailing slash by stripping the extra separator", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "m1",
        remotePath: "/downloads/incoming",
        localPath: "/local/incoming",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    // The trailing slash becomes the relative part; after stripping the leading separator it
    // is an empty string, so path.join returns the local path itself.
    const result = await service.translatePath("/downloads/incoming/");
    expect(result).toMatch(/local[\\/]incoming$/);
  });

  it("translates path that exactly equals the mapping remotePath (no subdirectory)", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "m1",
        remotePath: "/downloads",
        localPath: "/local/data",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    const result = await service.translatePath("/downloads");
    // Relative part is "", path.join("/local/data", "") === "/local/data"
    expect(result).toMatch(/local[\\/]data$/);
    // Must not have an extra trailing separator
    expect(result).not.toMatch(/[\\/]$/);
  });

  it("returns empty string unchanged when remotePath is empty", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "m1",
        remotePath: "/downloads",
        localPath: "/local/data",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    // Empty string does not start with any mapping prefix, so it passes through
    await expect(service.translatePath("")).resolves.toBe("");
  });

  it("returns remotePath unchanged when storage returns no mappings", async () => {
    storage.getPathMappings.mockResolvedValue([]);

    const service = new PathMappingService(storage as never);
    await expect(service.translatePath("/some/remote/path")).resolves.toBe("/some/remote/path");
  });

  it("getAllMappings returns empty array when storage returns no mappings", async () => {
    storage.getPathMappings.mockResolvedValue([]);

    const service = new PathMappingService(storage as never);
    await expect(service.getAllMappings()).resolves.toEqual([]);
  });

  it("multiple mappings — longest prefix wins between /downloads and /downloads/games", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "base",
        remotePath: "/downloads",
        localPath: "/local/downloads",
        remoteHost: null,
      },
      {
        id: "games",
        remotePath: "/downloads/games",
        localPath: "/local/games",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    const result = await service.translatePath("/downloads/games/rom.zip");

    // Should match /downloads/games (longer prefix), not /downloads
    expect(result).toMatch(/local[\\/]games[\\/]rom\.zip$/);
    expect(result).not.toMatch(/local[\\/]downloads/);
  });

  it("path with no matching prefix returns the original path unchanged", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "m1",
        remotePath: "/downloads",
        localPath: "/local/downloads",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    await expect(service.translatePath("/media/roms/game.iso")).resolves.toBe(
      "/media/roms/game.iso"
    );
  });

  it("addMapping() then translatePath() round-trip uses the stored mapping", async () => {
    const mapping = {
      id: "rt1",
      remotePath: "/remote/roms",
      localPath: "/local/roms",
      remoteHost: null,
    };
    storage.addPathMapping.mockResolvedValue(mapping);
    // After adding, getPathMappings returns the new mapping
    storage.getPathMappings.mockResolvedValue([mapping]);

    const service = new PathMappingService(storage as never);
    await service.addMapping(mapping);
    const result = await service.translatePath("/remote/roms/zelda.rom");

    expect(result).toMatch(/local[\\/]roms[\\/]zelda\.rom$/);
  });

  it("resolves POSIX-style local paths to an absolute Windows path on Windows", async () => {
    storage.getPathMappings.mockResolvedValue([
      {
        id: "posix-local",
        remotePath: "/config",
        localPath: "/Users/Vincent/Repos",
        remoteHost: null,
      },
    ]);

    const service = new PathMappingService(storage as never);
    const result = await service.translatePath("/config/Downloads/game");

    if (process.platform === "win32") {
      expect(result).toMatch(/^[A-Z]:[\\/]Users[\\/]Vincent[\\/]Repos[\\/]Downloads[\\/]game$/i);
    } else {
      expect(result).toBe("/Users/Vincent/Repos/Downloads/game");
    }
  });

  describe("separator tolerance (rTorrent remote paths)", () => {
    const mk = (remotePath: string) => ({
      id: "m1",
      remotePath,
      localPath: "/mnt/sync/rutorrent",
      remoteHost: null,
    });

    it.each([
      ["/torrents/completed/", "/torrents/completed/Game"],
      ["/torrents/completed", "/torrents/completed//Game"],
      ["/torrents/completed/", "/torrents/completed"],
      ["/torrents/completed", "/torrents/completed/Game/"],
    ])("maps remote %s for client path %s", async (mappingRemote, clientPath) => {
      storage.getPathMappings.mockResolvedValue([mk(mappingRemote)]);
      const service = new PathMappingService(storage as never);
      const result = await service.translatePath(clientPath);
      expect(result.startsWith(path.resolve("/mnt/sync/rutorrent"))).toBe(true);
    });

    it("still does not match a sibling directory sharing the prefix", async () => {
      storage.getPathMappings.mockResolvedValue([mk("/torrents/completed")]);
      const service = new PathMappingService(storage as never);
      await expect(service.translatePath("/torrents/completed-old/Game")).resolves.toBe(
        "/torrents/completed-old/Game"
      );
    });

    const L = path.resolve("/mnt/sync/rutorrent");
    const run = async (mappings: Array<[string, string]>, client: string) => {
      storage.getPathMappings.mockResolvedValue(
        mappings.map(([r, l], i) => ({
          id: `m${i}`,
          remotePath: r,
          localPath: l,
          remoteHost: null,
        }))
      );
      return new PathMappingService(storage as never).translatePath(client);
    };

    it("maps Windows-style remote paths (backslashes, mixed, backslash mapping)", async () => {
      const expected = path.join(L, "Game");
      await expect(run([["C:\\Downloads", L]], "C:\\Downloads\\Game")).resolves.toBe(expected);
      await expect(run([["C:/Downloads", L]], "C:\\Downloads\\Game")).resolves.toBe(expected);
      await expect(run([["C:\\Downloads\\", L]], "C:/Downloads/Game")).resolves.toBe(expected);
      await expect(run([["C:\\Downloads", L]], "C:\\Downloads/\\Game\\")).resolves.toBe(expected);
    });

    it("does not match a Windows sibling folder", async () => {
      await expect(run([["C:\\Downloads", L]], "C:\\Downloads2\\Game")).resolves.toBe(
        "C:\\Downloads2\\Game"
      );
    });

    it("does not match /data/games2/x for mapping /data/games", async () => {
      await expect(run([["/data/games", L]], "/data/games2/x")).resolves.toBe("/data/games2/x");
    });

    it("root mapping '/' maps everything and stays confined", async () => {
      await expect(run([["/", L]], "/a/b")).resolves.toBe(path.join(L, "a", "b"));
      await expect(run([["/", L]], "//a//b/")).resolves.toBe(path.join(L, "a", "b"));
      await expect(run([["/", L]], "/")).resolves.toBe(L);
    });

    it("longest prefix wins even with trailing slashes on mappings", async () => {
      const L2 = path.resolve("/mnt/other");
      await expect(
        run(
          [
            ["/downloads/", L],
            ["/downloads/games/", L2],
          ],
          "/downloads/games//X"
        )
      ).resolves.toBe(path.join(L2, "X"));
    });

    it("keeps the mapping that already matched literally, even if a longer one matches loosely", async () => {
      const L2 = path.resolve("/mnt/other");
      // "/downloads/" matched this path before separators were compared loosely; the
      // loosely-matching "/downloads/games/" must not take the download to another mount.
      await expect(
        run(
          [
            ["/downloads/", L],
            ["/downloads/games/", L2],
          ],
          "/downloads//games/X"
        )
      ).resolves.toBe(path.join(L, "games", "X"));
    });

    it("never lets a POSIX root mapping claim a UNC or drive-letter path", async () => {
      await expect(run([["/", L]], "\\\\server\\share\\Game")).resolves.toBe(
        "\\\\server\\share\\Game"
      );
      await expect(run([["/", L]], "C:\\Downloads\\Game")).resolves.toBe("C:\\Downloads\\Game");
    });

    it("breaks a tie between identical remote paths by local path, not row order", async () => {
      const a: [string, string] = ["/downloads", "/mnt/a"];
      const b: [string, string] = ["/downloads", "/mnt/b"];
      expect(await run([a, b], "/downloads/G")).toBe(await run([b, a], "/downloads/G"));
    });

    it("refuses a tail that escapes the mapped base instead of using the base", async () => {
      const escape = "Refusing to process a path that escapes its downloader path mapping";
      await expect(run([["/data/games", L]], "/data/games/../../etc/passwd")).rejects.toThrow(
        escape
      );
      await expect(run([["/", L]], "/../../etc")).rejects.toThrow(escape);
      // Windows-style separators are directories, so the backslash form is refused too.
      await expect(run([["C:\\Downloads", L]], "C:\\Downloads\\..\\..\\x")).rejects.toThrow(escape);
      // A POSIX backslash is a file-name character: no escape, the name stays inside the base.
      // (on a Windows host path.join reads them as separators, so the guard refuses it)
      if (path.sep === "/") {
        await expect(run([["/data/games", L]], "/data/games/..\\..\\x")).resolves.toBe(
          path.join(L, "..\\..\\x")
        );
      } else {
        await expect(run([["/data/games", L]], "/data/games/..\\..\\x")).rejects.toThrow(escape);
      }
    });
  });

  it("keeps a backslash in the file-name tail verbatim", async () => {
    storage.getPathMappings.mockResolvedValue([
      { id: "m1", remotePath: "/downloads/", localPath: "/data/dl", remoteHost: null },
    ]);
    const service = new PathMappingService(storage as never);
    await expect(service.translatePath("/downloads//Game\\Part1")).resolves.toBe(
      path.join(path.resolve("/data/dl"), "Game\\Part1")
    );
  });

  describe("POSIX backslashes and Windows tails", () => {
    const L = path.resolve("/data/dl");
    const run = async (mappings: Array<[string, string]>, remote: string) => {
      storage.getPathMappings.mockResolvedValue(
        mappings.map(([remotePath, localPath], n) => ({
          id: `m${n}`,
          remotePath,
          localPath,
          remoteHost: null,
        }))
      );
      return new PathMappingService(storage as never).translatePath(remote);
    };

    it("refuses a POSIX name that starts or ends with a backslash instead of picking a folder", async () => {
      // The old code dropped that backslash and a later one kept it: two different folders.
      await expect(run([["/downloads", L]], "/downloads/Game\\")).rejects.toThrow(
        "two different folders"
      );
      await expect(run([["/downloads", L]], "/downloads/\\Game")).rejects.toThrow(
        "two different folders"
      );
      // An interior backslash is one file name and stays as it is.
      await expect(run([["/downloads", L]], "/downloads/Ga\\me")).resolves.toBe(
        path.join(L, "Ga\\me")
      );
    });

    it("does not read a POSIX backslash as a directory boundary when choosing a mapping", async () => {
      const special = path.resolve("/data/special");
      await expect(
        run(
          [
            ["/downloads", L],
            ["/downloads/Game", special],
          ],
          "/downloads/Game\\Part1"
        )
      ).resolves.toBe(path.join(L, "Game\\Part1"));
    });

    it("turns the separators of a nested Windows-style tail into directories", async () => {
      await expect(
        run([["C:\\Downloads", "/mnt/downloads"]], "C:\\Downloads\\category\\Game")
      ).resolves.toBe(path.join(path.resolve("/mnt/downloads"), "category", "Game"));
    });

    it("picks the same mapping whatever the row order when two normalize alike", async () => {
      const other = path.resolve("/data/other");
      const a: [string, string] = ["/downloads/", L];
      const b: [string, string] = ["/downloads", other];
      const first = await run([a, b], "/downloads/Game");
      const second = await run([b, a], "/downloads/Game");
      expect(first).toBe(second);
    });

    it("breaks a tie between same-length spellings by string order, not row order", async () => {
      const a: [string, string] = ["C:\\Downloads", "/mnt/a"];
      const b: [string, string] = ["C:/Downloads", "/mnt/b"];
      const first = await run([a, b], "C:\\Downloads\\Game");
      const second = await run([b, a], "C:\\Downloads\\Game");
      expect(first).toBe(second);
    });

    it("maps children of a filesystem-root base", async () => {
      const root = path.parse(path.resolve("/")).root;
      await expect(run([["/data", root]], "/data/movies/x")).resolves.toBe(
        path.join(root, "movies", "x")
      );
    });

    it("keeps a UNC share distinct from a POSIX path with the same segments", async () => {
      await expect(run([["\\\\server\\share", L]], "/server/share/Game")).resolves.toBe(
        "/server/share/Game"
      );
      await expect(run([["\\\\server\\share", L]], "\\\\server\\share\\Game")).resolves.toBe(
        path.join(L, "Game")
      );
    });

    it("trims a very long run of slashes quickly", async () => {
      const start = Date.now();
      await run([["/downloads", L]], "/downloads/Game" + "/".repeat(40000) + "x");
      expect(Date.now() - start).toBeLessThan(500);
    });
  });
});

describe("PathMappingService lenient matching and the filesystem", () => {
  const storage = { getPathMappings: vi.fn() };
  const service = new PathMappingService(storage as never);

  it("leaves an existing path inside a local root untouched, and maps one that is not there", async () => {
    // The downloader sees the same mount as Questarr: a doubled slash must not make the
    // lenient pass swap an existing item for one under another mapping's folder.
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const shared = path.join(tmp, "shared");
      const other = path.join(tmp, "other");
      await fs.mkdir(path.join(shared, "games", "X"), { recursive: true });
      await fs.mkdir(other);
      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: `${shared}/games/`, localPath: other, remoteHost: null },
        { id: "b", remotePath: "/mnt/x", localPath: shared, remoteHost: null },
      ]);
      const doubled = `${shared}//games//X`;
      await expect(service.translatePath(doubled)).resolves.toBe(doubled);
      // Not present locally: the mapping that matches it leniently applies.
      await expect(service.translatePath(`${shared}//games//Y`)).resolves.toBe(
        path.join(other, "Y")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses a Windows-style report when a flat file with backslashes in its name exists (POSIX host)", async () => {
    if (process.platform === "win32") return;
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const base = path.join(tmp, "base");
      await fs.mkdir(base);
      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: "C:/dl", localPath: base, remoteHost: null },
      ]);
      // Nothing flat on disk: the nested reading applies.
      await expect(service.translatePath("C:/dl/a\\b")).resolves.toBe(path.join(base, "a", "b"));
      // A flat file named "a\\b" exists too: which item is meant cannot be told.
      await fs.writeFile(path.join(base, "a\\b"), "x");
      await expect(service.translatePath("C:/dl/a\\b")).rejects.toThrow("two different items");
      // The literal tail is probed, trailing backslash included.
      await expect(service.translatePath("C:/dl/Game\\")).resolves.toBe(path.join(base, "Game"));
      await fs.writeFile(path.join(base, "a\\b\\"), "x");
      await expect(service.translatePath("C:/dl/a\\b\\")).rejects.toThrow("two different items");
      // A flat name that is a link leaving the mapped folder is not probed.
      await fs.writeFile(path.join(tmp, "outside"), "x");
      await fs.symlink(path.join(tmp, "outside"), path.join(base, "esc\\y"));
      await expect(service.translatePath("C:/dl/esc\\y")).resolves.toBe(
        path.join(base, "esc", "y")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses a lenient match whose mapped folder links to another mount, but allows a linked mapped folder", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const base = path.join(tmp, "base");
      const other = path.join(tmp, "other");
      await fs.mkdir(path.join(other, "Game"), { recursive: true });
      await fs.mkdir(base);
      await fs.symlink(other, path.join(base, "link"));
      // The mapped folder itself may be a symlink (a NAS mount).
      const linkedBase = path.join(tmp, "linked-base");
      await fs.mkdir(path.join(other, "inner"), { recursive: true });
      await fs.symlink(path.join(other, "inner"), linkedBase);
      await fs.mkdir(path.join(other, "inner", "Game"));

      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: "/downloads//", localPath: base, remoteHost: null },
        { id: "b", remotePath: "/nas/", localPath: linkedBase, remoteHost: null },
      ]);
      await expect(service.translatePath("/downloads/link/Game")).rejects.toThrow(
        "escapes its downloader path mapping"
      );
      // A literal match keeps resolving as before, whatever the folder links to.
      await expect(service.translatePath("/downloads//link/Game")).resolves.toBe(
        path.join(base, "link", "Game")
      );
      await expect(service.translatePath("/nas//Game")).resolves.toBe(
        path.join(linkedBase, "Game")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses a missing child below an escaping link, and a Windows-style tail that crosses one", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const base = path.join(tmp, "base");
      const other = path.join(tmp, "other");
      await fs.mkdir(base);
      await fs.mkdir(other);
      await fs.symlink(other, path.join(base, "link"));
      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: "/downloads//", localPath: base, remoteHost: null },
        { id: "b", remotePath: "D:\\dl", localPath: base, remoteHost: null },
      ]);
      // Lenient match, the child does not exist yet.
      await expect(service.translatePath("/downloads/link/Missing")).rejects.toThrow(
        "escapes its downloader path mapping"
      );
      // Literal match, but the backslash now separates folders and crosses the link.
      await expect(service.translatePath("D:\\dl\\link\\Game")).rejects.toThrow(
        "escapes its downloader path mapping"
      );
      // A plain child still maps.
      await expect(service.translatePath("D:\\dl\\real\\Game")).resolves.toBe(
        path.join(base, "real", "Game")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("does not keep an existing path whose link leaves every local root", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const shared = path.join(tmp, "shared");
      const other = path.join(tmp, "other");
      const outside = path.join(tmp, "outside");
      await fs.mkdir(path.join(shared, "games"), { recursive: true });
      await fs.mkdir(path.join(other, "X"), { recursive: true });
      await fs.mkdir(path.join(outside, "X"), { recursive: true });
      await fs.symlink(path.join(outside, "X"), path.join(shared, "games", "X"));
      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: `${shared}/games/`, localPath: other, remoteHost: null },
        { id: "b", remotePath: "/mnt/x", localPath: shared, remoteHost: null },
      ]);
      await expect(service.translatePath(`${shared}//games//X`)).resolves.toBe(
        path.join(other, "X")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses tails below a dangling link, a backslash child behind a link, and link/.. shortcuts", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pms-"));
    try {
      const base = path.join(tmp, "base");
      const other = path.join(tmp, "other");
      await fs.mkdir(path.join(base, "sub"), { recursive: true });
      await fs.mkdir(path.join(other, "sub"), { recursive: true });
      await fs.mkdir(path.join(other, "X"));
      await fs.symlink(path.join(tmp, "not-there-yet"), path.join(base, "dangle"));
      await fs.symlink(other, path.join(base, "link"));
      await fs.symlink(path.join(other, "sub"), path.join(base, "sub", "hop"));
      storage.getPathMappings.mockResolvedValue([
        { id: "a", remotePath: "/downloads//", localPath: base, remoteHost: null },
        { id: "b", remotePath: "/posix/", localPath: base, remoteHost: null },
        { id: "c", remotePath: `${base}//`, localPath: base, remoteHost: null },
      ]);
      // Dangling link: a missing child below it is not "inside" the mapped folder.
      await expect(service.translatePath("/downloads/dangle/Missing")).rejects.toThrow(
        "escapes its downloader path mapping"
      );
      // A literal POSIX match whose tail has a backslash goes through the same check.
      // A POSIX name with an interior backslash is one file name; on a Windows host path.join
      // reads it as a separator, so the link is crossed and the path refused.
      if (path.sep === "/") {
        await expect(service.translatePath("/posix/link\\x")).resolves.toBe(
          path.join(base, "link\\x")
        );
      } else {
        await expect(service.translatePath("/posix/link\\x")).rejects.toThrow(
          "escapes its downloader path mapping"
        );
      }
      // A name that starts or ends with a backslash could mean two folders: refused.
      await expect(service.translatePath("/posix/\\x")).rejects.toThrow("two different folders");
      await expect(service.translatePath("/posix/x\\")).rejects.toThrow("two different folders");
      // "link/.." is not collapsed before the existence and containment probes.
      await expect(service.translatePath(`${base}/sub/hop/../X`)).resolves.toBe(
        path.join(base, "sub", "X")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

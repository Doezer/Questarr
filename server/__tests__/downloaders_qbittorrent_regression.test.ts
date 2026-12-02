// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Downloader } from "../../shared/schema.js";
import { QBittorrentClient } from "../downloaders/qbittorrent.js";
import { isSafeUrl, safeFetch } from "../ssrf.js";

vi.mock("../logger.js", () => ({
  downloadersLogger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn(),
  safeFetch: vi.fn((url: string, options?: RequestInit) => global.fetch(url, options)),
}));

const fetchMock = vi.fn();
global.fetch = fetchMock as unknown as typeof fetch;

const createDownloader = (overrides: Partial<Downloader> = {}): Downloader => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  return {
    id: "dl-1",
    name: "Downloader",
    type: "qbittorrent",
    url: "http://localhost:8080",
    enabled: true,
    priority: 1,
    port: null,
    useSsl: false,
    urlPath: null,
    username: "admin",
    password: "password",
    downloadPath: null,
    category: null,
    label: null,
    addStopped: false,
    removeCompleted: false,
    postImportCategory: null,
    settings: null,
    allowSelfSignedCertificate: false,
    allowInsecureLan: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
};

/** The tag a `/torrents/info?tag=` lookup asks for, as qBittorrent reports it on the torrent. */
const tagFromInfoPath = (path: string): string => decodeURIComponent(path.split("tag=")[1] ?? "");

const emptyHeaders = {
  entries: () => [][Symbol.iterator](),
  get: () => null,
};

const jsonHeaders = {
  entries: () => [][Symbol.iterator](),
  get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null),
};

describe("qbittorrent regression coverage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.mocked(isSafeUrl).mockResolvedValue(true);
  });

  it("covers auth helpers, base URL normalization, and status mapping branches", async () => {
    const client = new QBittorrentClient(
      createDownloader({
        url: "qb.local/root/",
        port: 8080,
        useSsl: true,
        urlPath: "nested/",
      })
    ) as unknown as {
      cookie: string | null;
      authenticate(force?: boolean): Promise<void>;
      getBaseUrl(): string;
      mapQBittorrentStatus(torrent: Record<string, unknown>): Record<string, unknown>;
    };

    expect(client.getBaseUrl()).toBe("https://qb.local:8080/root/nested");

    const noAuthClient = new QBittorrentClient(
      createDownloader({
        username: null,
        password: null,
      } as Partial<Downloader>)
    ) as unknown as {
      cookie: string | null;
      authenticate(force?: boolean): Promise<void>;
    };
    await expect(noAuthClient.authenticate()).resolves.toBeUndefined();
    expect(noAuthClient.cookie).toBeNull();

    expect(
      client.mapQBittorrentStatus({
        hash: "hash-up",
        name: "Uploading",
        state: "forcedUP",
        progress: 0.5,
        dlspeed: 0,
        upspeed: 10,
        eta: 15,
        size: 100,
        downloaded: 50,
        ratio: 1.2,
        num_seeds: 5,
        num_leechs: 1,
      }).status
    ).toBe("seeding");

    expect(
      client.mapQBittorrentStatus({
        hash: "hash-complete",
        name: "Complete paused",
        state: "pausedDL",
        progress: 1,
        dlspeed: 0,
        upspeed: 0,
        eta: 0,
        size: 100,
        downloaded: 100,
        ratio: 1,
        num_seeds: 1,
        num_leechs: 0,
      }).status
    ).toBe("completed");

    expect(
      client.mapQBittorrentStatus({
        hash: "hash-error",
        name: "Broken",
        state: "missingFiles",
        progress: 0.1,
        dlspeed: 0,
        upspeed: 0,
        eta: 0,
        size: 100,
        downloaded: 10,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
      }).status
    ).toBe("error");
  });

  it("covers authentication success, fallback cookie parsing, and failure branches", async () => {
    const client = new QBittorrentClient(createDownloader()) as unknown as {
      cookie: string | null;
      authenticate(force?: boolean): Promise<void>;
    };

    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => "Ok.",
      headers: {
        getSetCookie: () => [],
        get: (name: string) =>
          name.toLowerCase() === "set-cookie" ? "SID=fallback123; Path=/" : null,
      },
    } as Response);

    await client.authenticate(true);
    expect(client.cookie).toBe("SID=fallback123");

    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => "Forbidden",
      headers: {
        getSetCookie: () => [],
        get: () => null,
      },
    } as Response);
    await expect(client.authenticate(true)).rejects.toThrow("Authentication failed: Forbidden");
    expect(client.cookie).toBeNull();

    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => "Ok.",
      headers: {
        getSetCookie: () => [],
        get: () => null,
      },
    } as Response);
    await expect(client.authenticate(true)).resolves.toBeUndefined();
    expect(client.cookie).toBeNull();

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      text: async () => "denied",
      headers: {
        getSetCookie: () => [],
        get: () => null,
      },
    } as Response);
    await expect(client.authenticate(true)).rejects.toThrow(
      "Authentication failed: 403 Forbidden - denied"
    );
  });

  it("covers status/detail/list/control branches", async () => {
    const client = new QBittorrentClient(createDownloader());
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };

    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi.spyOn(privateClient, "makeRequest");

    makeRequestSpy
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            hash: "hash-1",
            name: "Torrent",
            state: "downloading",
            progress: 0.5,
            dlspeed: 10,
            upspeed: 1,
            eta: 30,
            size: 100,
            downloaded: 50,
            ratio: 0.5,
            num_seeds: 2,
            num_leechs: 3,
          },
        ],
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            hash: "hash-2",
            name: "Missing props",
            state: "uploading",
            progress: 1,
            dlspeed: 0,
            upspeed: 10,
            eta: 0,
            size: 100,
            downloaded: 100,
            ratio: 2,
            num_seeds: 4,
            num_leechs: 0,
            save_path: "/downloads",
            category: "games",
          },
        ],
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ addition_date: 0, completion_date: 0, peers_total: 5, peers: 2 }),
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            hash: "hash-3",
            name: "Error torrent",
            state: "error",
            progress: 0.1,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            size: 100,
            downloaded: 10,
            ratio: 0,
            num_seeds: 0,
            num_leechs: 0,
          },
        ],
      } as Response)
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockResolvedValueOnce({ ok: true } as Response);

    await expect(client.getDownloadStatus("hash-1")).resolves.toMatchObject({
      status: "downloading",
      progress: 50,
    });
    await expect(client.getDownloadStatus("missing")).resolves.toBeNull();
    await expect(client.getDownloadDetails("hash-2")).resolves.toMatchObject({
      hash: "hash-2",
      files: [],
      trackers: [],
      totalPeers: 5,
      connectedPeers: 2,
    });
    await expect(client.getAllDownloads()).resolves.toEqual([
      expect.objectContaining({ status: "error" }),
    ]);
    await expect(client.pauseDownload("hash-3")).resolves.toEqual({
      success: true,
      message: "Download paused successfully",
    });
    await expect(client.resumeDownload("hash-3")).resolves.toEqual({
      success: true,
      message: "Download resumed successfully",
    });
    await expect(client.removeDownload("hash-3", true)).resolves.toEqual({
      success: true,
      message: "Download removed successfully",
    });

    makeRequestSpy.mockRejectedValueOnce(new Error("status boom"));
    await expect(client.getDownloadStatus("boom")).resolves.toBeNull();
    makeRequestSpy.mockRejectedValueOnce(new Error("details boom"));
    await expect(client.getDownloadDetails("boom")).resolves.toBeNull();
    makeRequestSpy.mockRejectedValueOnce(new Error("list boom"));
    await expect(client.getAllDownloads()).resolves.toEqual([]);
    makeRequestSpy.mockRejectedValueOnce(new Error("pause boom"));
    await expect(client.pauseDownload("boom")).resolves.toEqual({
      success: false,
      message: "Failed to pause download: pause boom",
    });
    makeRequestSpy.mockRejectedValueOnce(new Error("resume boom"));
    await expect(client.resumeDownload("boom")).resolves.toEqual({
      success: false,
      message: "Failed to resume download: resume boom",
    });
    makeRequestSpy.mockRejectedValueOnce(new Error("remove boom"));
    await expect(client.removeDownload("boom")).resolves.toEqual({
      success: false,
      message: "Failed to remove download: remove boom",
    });
  });

  it("uses the 5.x stop/start endpoints and falls back to pause/resume on 4.x", async () => {
    type PrivateClient = {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };

    // A fresh client per call, exactly like DownloaderManager.createClient().
    const newClient = (id: string) => {
      const client = new QBittorrentClient(createDownloader({ id }));
      const priv = client as unknown as PrivateClient;
      vi.spyOn(priv, "authenticate").mockResolvedValue(undefined);
      return { client, spy: vi.spyOn(priv, "makeRequest") };
    };

    const modern = newClient("dl-modern");
    modern.spy.mockResolvedValue({ ok: true } as Response);

    await expect(modern.client.pauseDownload("hash-1")).resolves.toEqual({
      success: true,
      message: "Download paused successfully",
    });
    expect(modern.spy).toHaveBeenLastCalledWith(
      "POST",
      "/api/v2/torrents/stop",
      expect.any(String),
      expect.any(Object)
    );

    await expect(modern.client.resumeDownload("hash-1")).resolves.toEqual({
      success: true,
      message: "Download resumed successfully",
    });
    expect(modern.spy).toHaveBeenLastCalledWith(
      "POST",
      "/api/v2/torrents/start",
      expect.any(String),
      expect.any(Object)
    );

    // Older servers answer 404 on the new path: the legacy endpoint is used and remembered.
    const legacy = newClient("dl-legacy");
    legacy.spy
      .mockRejectedValueOnce(new Error("HTTP 404: Not Found - Endpoint does not exist"))
      .mockResolvedValue({ ok: true } as Response);

    await expect(legacy.client.pauseDownload("hash-2")).resolves.toEqual({
      success: true,
      message: "Download paused successfully",
    });
    expect(legacy.spy).toHaveBeenLastCalledWith(
      "POST",
      "/api/v2/torrents/pause",
      expect.any(String),
      expect.any(Object)
    );

    // The detection is cached per downloader, so the next client for the same
    // downloader (a new instance, as the manager builds one per action) does not
    // spend another doomed request on the 5.x path.
    const legacyAgain = newClient("dl-legacy");
    legacyAgain.spy.mockResolvedValue({ ok: true } as Response);

    await expect(legacyAgain.client.pauseDownload("hash-3")).resolves.toEqual({
      success: true,
      message: "Download paused successfully",
    });
    expect(legacyAgain.spy).toHaveBeenCalledTimes(1);
    expect(legacyAgain.spy).toHaveBeenLastCalledWith(
      "POST",
      "/api/v2/torrents/pause",
      expect.any(String),
      expect.any(Object)
    );

    // Any other failure is not a version signal and must surface unchanged.
    const failing = newClient("dl-failing");
    failing.spy.mockRejectedValueOnce(new Error("HTTP 500: Internal Server Error"));

    await expect(failing.client.pauseDownload("hash-4")).resolves.toEqual({
      success: false,
      message: "Failed to pause download: HTTP 500: Internal Server Error",
    });

    // ...including a failure whose *body* mentions 404: only the HTTP status decides.
    const failingBody = newClient("dl-failing-body");
    failingBody.spy
      .mockRejectedValueOnce(
        new Error("HTTP 500: Internal Server Error - Upstream returned HTTP 404")
      )
      .mockResolvedValue({ ok: true } as Response);

    await expect(failingBody.client.pauseDownload("hash-5")).resolves.toEqual({
      success: false,
      message:
        "Failed to pause download: HTTP 500: Internal Server Error - Upstream returned HTTP 404",
    });
    expect(failingBody.spy).toHaveBeenCalledTimes(1);
  });

  it("covers URL-add magnet branches and torrent-upload verification branches", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    const client = new QBittorrentClient(
      createDownloader({
        settings: JSON.stringify({ initialState: "force-started" }),
      })
    );
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };

    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi.spyOn(privateClient, "makeRequest");

    makeRequestSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Fails.",
        headers: emptyHeaders,
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ hash: "abcdef1234567890abcdef1234567890abcdef12" }],
      } as Response);

    await expect(
      client.addDownload({
        url: "magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12",
        title: "Duplicate magnet",
      })
    ).resolves.toEqual({
      success: true,
      id: "abcdef1234567890abcdef1234567890abcdef12",
      message: "Download already exists (qBittorrent)",
    });

    makeRequestSpy.mockReset();
    makeRequestSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Ok.",
        headers: emptyHeaders,
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response);
    const missingMagnetPromise = client.addDownload({
      url: "magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12",
      title: "Missing magnet",
    });
    await expect(missingMagnetPromise).resolves.toEqual({
      success: false,
      message: "Magnet link was accepted by qBittorrent but the torrent was not found afterwards",
    });

    makeRequestSpy.mockReset();
    makeRequestSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => "Nope",
      headers: emptyHeaders,
    } as Response);

    await expect(
      client.addDownload({
        url: "magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12",
        title: "Unexpected magnet",
      })
    ).resolves.toEqual({
      success: false,
      message: "Failed to add magnet link: Nope",
    });

    makeRequestSpy.mockReset();
    makeRequestSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Ok.",
        headers: emptyHeaders,
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Ok.",
        headers: emptyHeaders,
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-disposition"
            ? 'attachment; filename="questarr.torrent"'
            : null,
      },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    } as Response);

    const notFoundAfterUploadPromise = client.addDownload({
      url: "http://indexer.local/file.torrent?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12",
      title: "Upload not found",
    });
    await expect(notFoundAfterUploadPromise).resolves.toEqual({
      success: false,
      message: "Download was not added to qBittorrent (not found after adding)",
    });

    makeRequestSpy.mockReset();
    makeRequestSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Ok.",
        headers: emptyHeaders,
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Fails.",
        headers: emptyHeaders,
      } as Response);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      arrayBuffer: async () => new Uint8Array([7, 8, 9]).buffer,
    } as Response);

    await expect(
      client.addDownload({
        url: "http://indexer.local/file3.torrent",
        title: "Duplicate upload",
      })
    ).resolves.toEqual({
      success: true,
      message: "Download already exists or invalid download (qBittorrent)",
    });

    setTimeoutSpy.mockRestore();
  });

  it("covers qBittorrent recent-match success for non-magnet URL adds", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    const client = new QBittorrentClient(createDownloader());
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };

    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    vi.spyOn(privateClient, "makeRequest")
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Ok.",
        headers: emptyHeaders,
      } as Response)
      .mockImplementationOnce(
        async (_method, path) =>
          ({
            ok: true,
            json: async () => [
              {
                hash: "recent-hash",
                name: "Verified upload",
                added_on: Math.floor(Date.now() / 1000),
                tags: tagFromInfoPath(path),
              },
            ],
          }) as Response
      );

    await expect(
      client.addDownload({
        url: "http://indexer.local/file2.torrent",
        title: "Verified upload",
      })
    ).resolves.toEqual({
      success: true,
      id: "recent-hash",
      message: "Download added successfully",
    });

    setTimeoutSpy.mockRestore();
  });

  // qBittorrent before 4.4 ignores `?tag=` and lists every torrent, so the newest
  // entry can belong to another download entirely (wrong import, or moving/deleting
  // someone else's files). Only the torrent actually carrying our tag may match.
  describe("when qBittorrent ignores the tag filter", () => {
    const runUrlAdd = async (listing: (path: string) => Record<string, unknown>[]) => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        callback: TimerHandler,
        _delay?: number,
        ...args: unknown[]
      ) => {
        if (typeof callback === "function") callback(...args);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout);

      try {
        const client = new QBittorrentClient(createDownloader());
        const privateClient = client as unknown as {
          authenticate(force?: boolean): Promise<void>;
          makeRequest(method: string, path: string, body?: string | Buffer): Promise<Response>;
        };
        vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
        vi.spyOn(privateClient, "makeRequest").mockImplementation(async (_method, path) => {
          if (path === "/api/v2/torrents/add") {
            return {
              ok: true,
              status: 200,
              text: async () => "Ok.",
              headers: emptyHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info")) {
            return { ok: true, json: async () => listing(path) } as Response;
          }
          return { ok: true, status: 200, text: async () => "" } as Response;
        });

        return await client.addDownload({
          url: "http://indexer.local/wanted.torrent",
          title: "Wanted Game",
        });
      } finally {
        setTimeoutSpy.mockRestore();
      }
    };

    it("picks the torrent carrying the tag instead of the first one listed", async () => {
      const now = Math.floor(Date.now() / 1000);
      const result = await runUrlAdd((path) => [
        { hash: "other-hash", name: "Other Game", added_on: now, tags: "" },
        { hash: "wanted-hash", name: "Wanted Game", added_on: now, tags: tagFromInfoPath(path) },
      ]);

      expect(result).toEqual({
        success: true,
        id: "wanted-hash",
        message: "Download added successfully",
      });
    });

    it("falls back to title matching when the client does not report tags at all", async () => {
      const now = Math.floor(Date.now() / 1000);
      const result = await runUrlAdd(() => [
        { hash: "other-hash", name: "Other Game", added_on: now },
        { hash: "wanted-hash", name: "Wanted.Game-GRP", added_on: now - 60 },
      ]);

      expect(result).toEqual({
        success: true,
        id: "wanted-hash",
        message: "Download added successfully",
      });
    });

    // qBittorrent 4.2.x to 4.3.2 report a `tags` string on every torrent but ignore
    // the `tags` parameter on add, so our tag never shows up on the new torrent.
    it("falls back to title matching when tags are reported but the add tag was not applied", async () => {
      const now = Math.floor(Date.now() / 1000);
      const result = await runUrlAdd(() => [
        { hash: "other-hash", name: "Other Game", added_on: now, tags: "" },
        { hash: "wanted-hash", name: "Wanted.Game-GRP", added_on: now - 60, tags: "" },
      ]);

      expect(result).toEqual({
        success: true,
        id: "wanted-hash",
        message: "Download added successfully",
      });
    });
  });

  it("removes the correlation tag when a non-magnet URL add already existed", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };

      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => "Fails.",
          headers: emptyHeaders,
        } as Response)
        .mockImplementationOnce(
          async (_method, path) =>
            ({
              ok: true,
              json: async () => [
                {
                  hash: "existing-hash",
                  name: "Already queued",
                  added_on: Math.floor(Date.now() / 1000),
                  tags: tagFromInfoPath(path),
                },
              ],
            }) as Response
        )
        .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "" } as Response);

      await expect(
        client.addDownload({
          url: "http://indexer.local/duplicate.torrent",
          title: "Already queued",
        })
      ).resolves.toEqual({
        success: true,
        id: "existing-hash",
        message: "Download already exists (qBittorrent)",
      });

      // The correlation tag is removed from the pre-existing torrent too,
      // not just on the freshly-added path.
      expect(makeRequestSpy).toHaveBeenCalledTimes(3);
      const addCallBody = String(makeRequestSpy.mock.calls[0][2]);
      const addTagMatch = addCallBody.match(/tags=(questarr-add-[^&]+)/);
      expect(addTagMatch).not.toBeNull();
      const addTag = addTagMatch![1];
      expect(makeRequestSpy).toHaveBeenNthCalledWith(
        3,
        "POST",
        "/api/v2/torrents/removeTags",
        `hashes=existing-hash&tags=${encodeURIComponent(addTag)}`,
        expect.any(Object)
      );
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("resolves the hash when qBittorrent v5+ accepts a URL add asynchronously", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };

      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        // qBittorrent >= 5.1 answers URL adds with HTTP 202 and JSON. The torrent
        // file still has to be fetched, so added_torrent_ids is empty here.
        .mockResolvedValueOnce({
          ok: true,
          status: 202,
          text: async () =>
            JSON.stringify({
              added_torrent_ids: [],
              failure_count: 0,
              pending_count: 1,
              success_count: 0,
            }),
          headers: jsonHeaders,
        } as unknown as Response)
        .mockImplementationOnce(
          async (_method, path) =>
            ({
              ok: true,
              json: async () => [
                {
                  hash: "async-hash",
                  name: "Queued via URL",
                  added_on: Math.floor(Date.now() / 1000),
                  tags: tagFromInfoPath(path),
                },
              ],
            }) as Response
        )
        .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "" } as Response);

      await expect(
        client.addDownload({
          url: "http://indexer.local/pending.torrent",
          title: "Queued via URL",
        })
      ).resolves.toEqual({
        success: true,
        id: "async-hash",
        message: "Download queued in qBittorrent",
      });

      // The initial add is tagged, and the poll looks the torrent up by that exact
      // same tag rather than by fuzzy title/recency matching, so a concurrent add
      // can't be mistaken for this one.
      const addCallBody = String(makeRequestSpy.mock.calls[0][2]);
      const addTagMatch = addCallBody.match(/tags=(questarr-add-[^&]+)/);
      expect(addTagMatch).not.toBeNull();
      const addTag = addTagMatch![1];

      const pollCallPath = String(makeRequestSpy.mock.calls[1][1]);
      expect(pollCallPath).toBe(`/api/v2/torrents/info?tag=${encodeURIComponent(addTag)}`);

      // Cleanup removes that exact same tag from the resolved torrent.
      const cleanupCallPath = String(makeRequestSpy.mock.calls[2][1]);
      const cleanupCallBody = String(makeRequestSpy.mock.calls[2][2]);
      expect(cleanupCallPath).toBe("/api/v2/torrents/removeTags");
      expect(cleanupCallBody).toBe(`hashes=async-hash&tags=${encodeURIComponent(addTag)}`);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("uploads the torrent file when a qBittorrent v5+ pending URL never materializes", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };

      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      let uploadStarted = false;
      const preUploadPollTags: string[] = [];
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockImplementation(async (_method, path, body) => {
          if (path === "/api/v2/torrents/add" && typeof body === "string") {
            return {
              ok: true,
              status: 202,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: [],
                  failure_count: 0,
                  pending_count: 1,
                  success_count: 0,
                }),
              headers: jsonHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=") && !uploadStarted) {
            preUploadPollTags.push(new URLSearchParams(path.split("?")[1]).get("tag") ?? "");
            return { ok: true, json: async () => [] } as Response;
          }
          if (path === "/api/v2/torrents/add" && Buffer.isBuffer(body)) {
            uploadStarted = true;
            return {
              ok: true,
              status: 200,
              text: async () => "Ok.",
              headers: emptyHeaders,
            } as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=") && uploadStarted) {
            return {
              ok: true,
              status: 200,
              json: async () => [
                {
                  hash: "fallback-hash",
                  name: "Pending via Prowlarr",
                  added_on: Math.floor(Date.now() / 1000),
                },
              ],
            } as Response;
          }
          if (path === "/api/v2/torrents/info?sort=added_on&reverse=true") {
            return {
              ok: true,
              json: async () => [
                {
                  hash: "fallback-hash",
                  name: "Pending via Prowlarr",
                  added_on: Math.floor(Date.now() / 1000),
                },
              ],
            } as Response;
          }
          if (path === "/api/v2/torrents/removeTags") {
            return { ok: true, status: 200, text: async () => "" } as Response;
          }
          throw new Error(`Unexpected qBittorrent request: ${path}`);
        });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);

      await expect(
        client.addDownload({
          url: "http://prowlarr.local/1/api?t=download&id=pending",
          title: "Pending via Prowlarr",
        })
      ).resolves.toEqual({
        success: true,
        id: "fallback-hash",
        message: "Download added successfully",
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(
        makeRequestSpy.mock.calls.some(
          ([, path, body]) => path === "/api/v2/torrents/add" && Buffer.isBuffer(body)
        )
      ).toBe(true);

      const initialBody = String(makeRequestSpy.mock.calls[0][2]);
      const tagMatch = initialBody.match(/tags=(questarr-add-[^&]+)/);
      expect(tagMatch).not.toBeNull();
      expect(preUploadPollTags.length).toBeGreaterThanOrEqual(10);
      expect(new Set(preUploadPollTags).size).toBe(1);
      expect(preUploadPollTags[0]).toBe(tagMatch![1]);
      const uploadBody = String(
        makeRequestSpy.mock.calls.find(
          ([, path, body]) => path === "/api/v2/torrents/add" && Buffer.isBuffer(body)
        )?.[2]
      );
      const uploadTagMatch = uploadBody.match(
        /Content-Disposition: form-data; name="tags"\r\n\r\n([^\r\n]+)/
      );
      expect(uploadTagMatch).not.toBeNull();
      expect(uploadTagMatch![1]).not.toBe(tagMatch![1]);
      expect(uploadTagMatch![1]).toMatch(/^questarr-fallback-/);
      expect(makeRequestSpy).toHaveBeenCalledWith(
        "POST",
        "/api/v2/torrents/removeTags",
        `hashes=fallback-hash&tags=${encodeURIComponent(uploadTagMatch![1])}`,
        expect.any(Object)
      );
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("treats a JSON success response from the torrent-file upload endpoint as success (qBittorrent v5.2+)", async () => {
    // Regression test for https://github.com/Doezer/Questarr/issues/868 —
    // qBittorrent v5.2+ returns JSON from the multipart upload endpoint too
    // (not just the URL-add endpoint), and the client was treating that as
    // an "Unexpected response" failure even though the torrent was added.
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };

      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockImplementation(async (_method, path, body) => {
          // URL-based add never materializes into a torrent, forcing the
          // torrent-file upload fallback.
          if (path === "/api/v2/torrents/add" && typeof body === "string") {
            return {
              ok: true,
              status: 202,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: [],
                  failure_count: 0,
                  pending_count: 1,
                  success_count: 0,
                }),
              headers: jsonHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=")) {
            return { ok: true, json: async () => [] } as Response;
          }
          // The torrent-file upload itself succeeds, but qBittorrent v5.2+
          // reports it as JSON instead of the legacy plain-text "Ok.".
          if (path === "/api/v2/torrents/add" && Buffer.isBuffer(body)) {
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: ["torrent_hash_abc123"],
                  failure_count: 0,
                  pending_count: 0,
                  success_count: 1,
                }),
              headers: jsonHeaders,
            } as Response;
          }
          if (path === "/api/v2/torrents/info?hashes=torrent_hash_abc123") {
            return {
              ok: true,
              status: 200,
              json: async () => [{ hash: "torrent_hash_abc123", name: "Pending via Prowlarr" }],
            } as Response;
          }
          if (path === "/api/v2/torrents/removeTags") {
            return { ok: true, status: 200, text: async () => "" } as Response;
          }
          throw new Error(`Unexpected qBittorrent request: ${path}`);
        });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);

      await expect(
        client.addDownload({
          url: "http://prowlarr.local/1/api?t=download&id=pending",
          title: "Pending via Prowlarr",
        })
      ).resolves.toEqual({
        success: true,
        id: "torrent_hash_abc123",
        message: "Download added successfully",
      });

      expect(
        makeRequestSpy.mock.calls.some(
          ([, path, body]) => path === "/api/v2/torrents/add" && Buffer.isBuffer(body)
        )
      ).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("treats a JSON failure_count response from the torrent-file upload endpoint as a duplicate/invalid download (qBittorrent v5.2+)", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") callback(...args);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };
      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      let uploadStarted = false;
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockImplementation(async (_method, path, body) => {
          if (path === "/api/v2/torrents/add" && typeof body === "string") {
            return {
              ok: true,
              status: 202,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: [],
                  failure_count: 0,
                  pending_count: 1,
                  success_count: 0,
                }),
              headers: jsonHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=") && !uploadStarted) {
            return { ok: true, json: async () => [] } as Response;
          }
          // qBittorrent v5.2+ reports the "already exists / invalid" case as
          // JSON with a non-zero failure_count instead of the legacy "Fails.".
          if (path === "/api/v2/torrents/add" && Buffer.isBuffer(body)) {
            uploadStarted = true;
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: [],
                  failure_count: 1,
                  pending_count: 0,
                  success_count: 0,
                }),
              headers: jsonHeaders,
            } as Response;
          }
          if (path.includes("questarr-fallback-")) {
            return { ok: true, json: async () => [] } as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=")) {
            return {
              ok: true,
              json: async () => [
                {
                  hash: "existing-hash",
                  name: "Existing torrent",
                  added_on: 1,
                  tags: tagFromInfoPath(path),
                },
              ],
            } as Response;
          }
          if (path === "/api/v2/torrents/removeTags") {
            return { ok: true, status: 200, text: async () => "" } as Response;
          }
          throw new Error(`Unexpected qBittorrent request: ${path}`);
        });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);

      await expect(
        client.addDownload({
          url: "http://prowlarr.local/1/api?t=download&id=pending",
          title: "Pending via Prowlarr",
        })
      ).resolves.toEqual({
        success: true,
        id: "existing-hash",
        message: "Download already exists or invalid download (qBittorrent)",
      });

      expect(
        makeRequestSpy.mock.calls.some(
          ([, path, body]) => path === "/api/v2/torrents/add" && Buffer.isBuffer(body)
        )
      ).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("tracks the existing torrent when fallback upload is rejected as a duplicate", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") callback(...args);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };
      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      let uploadStarted = false;
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockImplementation(async (_method, path, body) => {
          if (path === "/api/v2/torrents/add" && typeof body === "string") {
            return {
              ok: true,
              status: 202,
              text: async () =>
                JSON.stringify({
                  added_torrent_ids: [],
                  failure_count: 0,
                  pending_count: 1,
                  success_count: 0,
                }),
              headers: jsonHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=") && !uploadStarted) {
            return { ok: true, json: async () => [] } as Response;
          }
          if (path === "/api/v2/torrents/add" && Buffer.isBuffer(body)) {
            uploadStarted = true;
            return {
              ok: true,
              status: 200,
              text: async () => "Fails.",
              headers: emptyHeaders,
            } as Response;
          }
          if (path.includes("questarr-fallback-")) {
            return { ok: true, json: async () => [] } as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=")) {
            return {
              ok: true,
              json: async () => [
                {
                  hash: "existing-hash",
                  name: "Existing torrent",
                  added_on: 1,
                  tags: tagFromInfoPath(path),
                },
              ],
            } as Response;
          }
          if (path === "/api/v2/torrents/removeTags") {
            return { ok: true, status: 200, text: async () => "" } as Response;
          }
          throw new Error(`Unexpected qBittorrent request: ${path}`);
        });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);

      await expect(
        client.addDownload({
          url: "http://prowlarr.local/1/api?t=download&id=pending-duplicate",
          title: "Pending duplicate",
        })
      ).resolves.toEqual({
        success: true,
        id: "existing-hash",
        message: "Download already exists or invalid download (qBittorrent)",
      });

      const removedTags = makeRequestSpy.mock.calls
        .filter(([, path]) => path === "/api/v2/torrents/removeTags")
        .map(([, , body]) => new URLSearchParams(body as string).get("tags"));
      expect(removedTags).toHaveLength(2);
      expect(removedTags).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^questarr-add-/),
          expect.stringMatching(/^questarr-fallback-/),
        ])
      );
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("keeps duplicate fallback success when correlation lookup fails", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") callback(...args);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(method: string, path: string, body?: string | Buffer): Promise<Response>;
      };
      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockImplementation(async (_method, path, body) => {
          if (path === "/api/v2/torrents/add" && typeof body === "string") {
            return {
              ok: true,
              status: 202,
              text: async () =>
                JSON.stringify({ pending_count: 1, failure_count: 0, success_count: 0 }),
              headers: jsonHeaders,
            } as unknown as Response;
          }
          if (path.startsWith("/api/v2/torrents/info?tag=") && !Buffer.isBuffer(body)) {
            if (path.includes("questarr-fallback-")) throw new Error("qBittorrent unavailable");
            return { ok: true, json: async () => [] } as Response;
          }
          if (path === "/api/v2/torrents/add" && Buffer.isBuffer(body)) {
            return {
              ok: true,
              status: 200,
              text: async () => "Fails.",
              headers: emptyHeaders,
            } as Response;
          }
          throw new Error(`Unexpected qBittorrent request: ${path}`);
        });

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);

      await expect(
        client.addDownload({
          url: "http://prowlarr.local/1/api?t=download&id=lookup-failure",
          title: "Lookup failure",
        })
      ).resolves.toEqual({
        success: true,
        message: "Download already exists or invalid download (qBittorrent)",
      });
      expect(makeRequestSpy).toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("does not upload a torrent file when pending polling is unavailable", async () => {
    const client = new QBittorrentClient(createDownloader());
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(method: string, path: string, body?: string | Buffer): Promise<Response>;
    };
    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi
      .spyOn(privateClient, "makeRequest")
      .mockImplementation(async (_method, path, body) => {
        if (path === "/api/v2/torrents/add" && typeof body === "string") {
          return {
            ok: true,
            status: 202,
            text: async () =>
              JSON.stringify({
                added_torrent_ids: [],
                failure_count: 0,
                pending_count: 1,
                success_count: 0,
              }),
            headers: jsonHeaders,
          } as unknown as Response;
        }
        if (path.startsWith("/api/v2/torrents/info?tag=")) {
          throw new Error("poll unavailable");
        }
        throw new Error(`Unexpected qBittorrent request: ${path}`);
      });

    await expect(
      client.addDownload({
        url: "http://prowlarr.local/1/api?t=download&id=unavailable",
        title: "Unavailable polling",
      })
    ).resolves.toMatchObject({ success: true, message: "Download queued in qBittorrent" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      makeRequestSpy.mock.calls.some(
        ([, path, body]) => path === "/api/v2/torrents/add" && Buffer.isBuffer(body)
      )
    ).toBe(false);
  });

  it("uses added_torrent_ids when qBittorrent v5+ adds a torrent immediately", async () => {
    const client = new QBittorrentClient(createDownloader());
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };

    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi
      .spyOn(privateClient, "makeRequest")
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            added_torrent_ids: ["immediate-hash"],
            failure_count: 0,
            pending_count: 0,
            success_count: 1,
          }),
        headers: jsonHeaders,
      } as unknown as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "" } as Response);

    await expect(
      client.addDownload({
        url: "http://indexer.local/immediate.torrent",
        title: "Added immediately",
      })
    ).resolves.toEqual({
      success: true,
      id: "immediate-hash",
      message: "Download added successfully",
    });

    // No polling needed when the hash is already known; the only extra call
    // is removing the exact correlation tag that was set on the add request.
    expect(makeRequestSpy).toHaveBeenCalledTimes(2);
    const addCallBody = String(makeRequestSpy.mock.calls[0][2]);
    const addTagMatch = addCallBody.match(/tags=(questarr-add-[^&]+)/);
    expect(addTagMatch).not.toBeNull();
    const addTag = addTagMatch![1];

    expect(makeRequestSpy).toHaveBeenNthCalledWith(
      2,
      "POST",
      "/api/v2/torrents/removeTags",
      `hashes=immediate-hash&tags=${encodeURIComponent(addTag)}`,
      expect.any(Object)
    );
  });

  it("still reports success without falling back to upload when hash polling fails", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      _delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function") {
        callback(...args);
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const client = new QBittorrentClient(createDownloader());
      const privateClient = client as unknown as {
        authenticate(force?: boolean): Promise<void>;
        makeRequest(
          method: string,
          path: string,
          body?: string | Buffer,
          additionalHeaders?: Record<string, string>
        ): Promise<Response>;
      };

      vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
      const makeRequestSpy = vi
        .spyOn(privateClient, "makeRequest")
        .mockResolvedValueOnce({
          ok: true,
          status: 202,
          text: async () =>
            JSON.stringify({
              added_torrent_ids: [],
              failure_count: 0,
              pending_count: 1,
              success_count: 0,
            }),
          headers: jsonHeaders,
        } as unknown as Response)
        // Every polling request fails; this must not fall through to the
        // torrent-file upload fallback (that would resubmit an already-accepted
        // download). It should still report success without a hash.
        .mockRejectedValue(new Error("network unreachable"));

      await expect(
        client.addDownload({
          url: "http://indexer.local/flaky-poll.torrent",
          title: "Queued via URL",
        })
      ).resolves.toEqual({
        success: true,
        correlationTag: expect.stringMatching(/^questarr-add-/),
        message: "Download queued in qBittorrent",
      });

      // 1 add request + 10 failed polling attempts, no upload fallback request.
      expect(makeRequestSpy).toHaveBeenCalledTimes(11);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("covers torrent-download failure, free-space fallbacks, and request error branches", async () => {
    const client = new QBittorrentClient(createDownloader());
    const privateClient = client as unknown as {
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
      getFreeSpace(): Promise<number>;
      makeRequestInternal?: unknown;
    };

    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi.spyOn(privateClient, "makeRequest");

    makeRequestSpy.mockRejectedValueOnce(new Error("url add failed"));
    vi.mocked(safeFetch).mockRejectedValueOnce(
      Object.assign(new Error("fetch failed"), {
        cause: { code: "ECONNREFUSED", message: "refused" },
      })
    );
    await expect(
      client.addDownload({
        url: "http://indexer.local/fail.torrent",
        title: "Fetch failure",
      })
    ).resolves.toEqual({
      success: false,
      message:
        "Failed to download torrent file: fetch failed (ECONNREFUSED) - The indexer refused the connection. Check if Prowlarr/Jackett is running and the port is correct.",
    });

    makeRequestSpy.mockReset();
    makeRequestSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ server_state: {} }) } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ free_space_on_disk: "NaN" }),
      } as Response);
    await expect(client.getFreeSpace()).resolves.toBe(0);

    makeRequestSpy.mockRejectedValueOnce(new Error("prefs boom"));
    await expect(client.getFreeSpace()).resolves.toBe(0);

    const rawClient = new QBittorrentClient(createDownloader()) as unknown as {
      cookie: string | null;
      authenticate(force?: boolean): Promise<void>;
      makeRequest(
        method: string,
        path: string,
        body?: string | Buffer,
        additionalHeaders?: Record<string, string>
      ): Promise<Response>;
    };
    rawClient.cookie = "SID=old";
    const authenticateSpy = vi.spyOn(rawClient, "authenticate").mockImplementation(async () => {
      rawClient.cookie = "SID=new";
    });

    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: async () => "expired",
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: "Offline",
        text: async () => "still bad",
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Server Error",
        text: async () => "boom",
      } as Response);

    await expect(rawClient.makeRequest("GET", "/api/v2/fail")).rejects.toThrow(
      "HTTP 503: Offline - still bad"
    );
    await expect(rawClient.makeRequest("GET", "/api/v2/direct-fail")).rejects.toThrow(
      "HTTP 500: Server Error - boom"
    );
    expect(authenticateSpy).toHaveBeenCalledWith(true);
  });
});

describe("QBittorrentClient.findTorrentByTag — async correlation tag resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.mocked(isSafeUrl).mockResolvedValue(true);
  });

  type PrivateClient = {
    authenticate(force?: boolean): Promise<void>;
    makeRequest(method: string, path: string, body?: string | Buffer): Promise<Response>;
  };

  const mockTagLookup = (client: QBittorrentClient, torrents: unknown[] | Error) => {
    const privateClient = client as unknown as PrivateClient;
    vi.spyOn(privateClient, "authenticate").mockResolvedValue(undefined);
    const makeRequestSpy = vi.spyOn(privateClient, "makeRequest");
    if (torrents instanceof Error) {
      makeRequestSpy.mockRejectedValue(torrents);
    } else {
      makeRequestSpy.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => torrents,
      } as Response);
    }
    return makeRequestSpy;
  };

  it("returns the torrent hash when a matching tag is found", async () => {
    const client = new QBittorrentClient(createDownloader());
    const makeRequestSpy = mockTagLookup(client, [
      {
        hash: "resolvedhash123",
        name: "Async Game",
        state: "downloading",
        progress: 0.5,
        tags: "questarr-add-abc123",
      },
    ]);

    const result = await client.findTorrentByTag("questarr-add-abc123");

    expect(result).toBe("resolvedhash123");
    expect(makeRequestSpy).toHaveBeenCalledWith(
      "GET",
      `/api/v2/torrents/info?tag=${encodeURIComponent("questarr-add-abc123")}`
    );
  });

  it("returns null when no torrent matches the tag", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, []);

    const result = await client.findTorrentByTag("questarr-add-notyet");

    expect(result).toBeNull();
  });

  it("returns null when the API response has no hash field", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, [{ name: "Broken Entry", state: "error" }]);

    const result = await client.findTorrentByTag("questarr-add-broken");

    expect(result).toBeNull();
  });

  it("propagates API errors instead of reporting no match", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, new Error("boom"));

    // A transport/API failure must not be mistaken for "torrent not visible
    // yet" — cron skips the cycle on a thrown error rather than counting a miss.
    await expect(client.findTorrentByTag("questarr-add-error")).rejects.toThrow("boom");
  });

  it("returns the first match when multiple torrents share the tag", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, [
      { hash: "firsthash", name: "Game 1", tags: "questarr-add-multi" },
      { hash: "secondhash", name: "Game 2", tags: "other, questarr-add-multi" },
    ]);

    const result = await client.findTorrentByTag("questarr-add-multi");

    // Should return the first match.
    expect(result).toBe("firsthash");
  });

  // qBittorrent before 4.4 ignores the `tag` filter and answers with every torrent,
  // so the first entry may belong to a completely different download.
  it("ignores torrents that do not carry the tag when the filter is not applied", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, [
      { hash: "otherhash", name: "Someone else's torrent", tags: "" },
      { hash: "taggedhash", name: "Async Game", tags: "seeding, questarr-add-old" },
    ]);

    const result = await client.findTorrentByTag("questarr-add-old");

    expect(result).toBe("taggedhash");
  });

  it("returns null rather than guessing when no torrent carries the tag", async () => {
    const client = new QBittorrentClient(createDownloader());
    mockTagLookup(client, [
      { hash: "otherhash", name: "Someone else's torrent", tags: "" },
      // A tag that only shares a prefix is not the same tag.
      { hash: "prefixhash", name: "Lookalike", tags: "questarr-add-old-2" },
    ]);

    const result = await client.findTorrentByTag("questarr-add-old");

    expect(result).toBeNull();
  });
});

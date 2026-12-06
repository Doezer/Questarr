import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Downloader } from "../../shared/schema.js";

const fetchMock = vi.fn();
const safeFetchMock = vi.fn();
const httpsRequestMock = vi.fn();

vi.mock("https", () => ({
  default: {
    request: httpsRequestMock,
  },
}));

vi.mock("../logger.js", () => ({
  downloadersLogger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: safeFetchMock,
  resolveSafeAddress: vi.fn().mockResolvedValue({ address: "127.0.0.1", family: 4 }),
}));

global.fetch = fetchMock as unknown as typeof fetch;

const { isSafeUrl } = await import("../ssrf.js");
const { SABnzbdClient } = await import("../downloaders/sabnzbd.js");

const createDownloader = (overrides: Partial<Downloader> = {}): Downloader => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  return {
    id: "sab-coverage",
    name: "SABnzbd",
    type: "sabnzbd",
    url: "sab.local",
    enabled: true,
    priority: 1,
    port: null,
    useSsl: false,
    urlPath: null,
    username: "api-key",
    password: null,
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

const queueResponse = (slots: Array<Record<string, unknown>>, speed = "0") =>
  ({
    ok: true,
    json: async () => ({
      queue: {
        slots,
        speed,
      },
    }),
  }) as Response;

const historyResponse = (slots?: Array<Record<string, unknown>>) =>
  ({
    ok: true,
    json: async () => ({
      history: {
        slots,
      },
    }),
  }) as Response;

// Casts a client to expose its private fetchWithFallback for spying, without
// repeating the cast/spy pair at every call site.
const spyOnFetchWithFallback = (client: InstanceType<typeof SABnzbdClient>) =>
  vi.spyOn(
    client as unknown as { fetchWithFallback: (...args: unknown[]) => Promise<Response> },
    "fetchWithFallback"
  );

class MockRequest extends EventEmitter {
  public writes: Array<Buffer | string> = [];

  destroy = vi.fn();

  write = vi.fn((chunk: Buffer | string) => {
    this.writes.push(chunk);
  });

  end = vi.fn();
}

describe("sabnzbd remaining regression coverage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    safeFetchMock.mockReset();
    httpsRequestMock.mockReset();
    vi.mocked(isSafeUrl).mockResolvedValue(true);
  });

  it("covers URL normalization, fetchInsecure branches, testConnection, and addDownload edge paths", async () => {
    const helperClient = new SABnzbdClient(
      createDownloader({
        url: "sab.local/root/",
        useSsl: true,
        port: 8085,
      })
    ) as unknown as {
      getBaseUrl(): string;
      fetchInsecure(url: string, options: RequestInit): Promise<Response>;
    };
    expect(helperClient.getBaseUrl()).toBe("https://sab.local:8085/root");

    const invalidUrlClient = new SABnzbdClient(
      createDownloader({
        url: "http://bad host/",
      })
    ) as unknown as {
      getBaseUrl(): string;
    };
    expect(invalidUrlClient.getBaseUrl()).toBe("http://bad host");

    httpsRequestMock.mockImplementationOnce(
      (
        _url: string,
        _options: Record<string, unknown>,
        callback: (response: EventEmitter & Record<string, unknown>) => void
      ) => {
        const request = new MockRequest();
        request.end.mockImplementation(() => {
          const response = new EventEmitter() as EventEmitter & Record<string, unknown>;
          response.statusCode = 200;
          response.statusMessage = "OK";
          response.headers = { "content-type": "application/json" };
          callback(response);
          response.emit("data", Buffer.from('{"ok":true}'));
          response.emit("end");
        });
        return request;
      }
    );
    const insecureJson = await helperClient.fetchInsecure("https://sab.local", {
      method: "POST",
      body: "payload",
      headers: { Accept: "application/json" },
    });
    await expect(insecureJson.clone().text()).resolves.toBe('{"ok":true}');
    await expect(insecureJson.json()).resolves.toEqual({ ok: true });
    expect(insecureJson.headers.get("content-type")).toBe("application/json");

    httpsRequestMock.mockImplementationOnce(
      (
        _url: string,
        _options: Record<string, unknown>,
        callback: (response: EventEmitter & Record<string, unknown>) => void
      ) => {
        const request = new MockRequest();
        request.end.mockImplementation(() => {
          const response = new EventEmitter() as EventEmitter & Record<string, unknown>;
          response.statusCode = 200;
          response.statusMessage = "OK";
          response.headers = {};
          callback(response);
          response.emit("data", Buffer.from("not-json"));
          response.emit("end");
        });
        return request;
      }
    );
    const insecureInvalidJson = await helperClient.fetchInsecure("https://sab.local", {});
    await expect(insecureInvalidJson.json()).rejects.toThrow();

    httpsRequestMock.mockImplementationOnce(() => {
      const request = new MockRequest();
      request.end.mockImplementation(() => {
        request.emit("timeout");
      });
      return request;
    });
    await expect(helperClient.fetchInsecure("https://sab.local", {})).rejects.toThrow("Timeout");

    httpsRequestMock.mockImplementationOnce(() => {
      const request = new MockRequest();
      request.end.mockImplementation(() => {
        request.emit("error", new Error("socket boom"));
      });
      return request;
    });
    await expect(helperClient.fetchInsecure("https://sab.local", {})).rejects.toThrow(
      "socket boom"
    );

    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    fetchWithFallbackSpy.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Broken",
      text: async () => {
        throw new Error("no body");
      },
    } as Response);
    await expect(client.testConnection()).resolves.toEqual({
      success: false,
      message:
        "Failed to connect to SABnzbd at http://sab.local: HTTP 500: Broken - No error details",
    });

    safeFetchMock.mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
    } as Response);
    fetchWithFallbackSpy.mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: async () => {
        throw new Error("no body");
      },
    } as Response);
    await expect(
      client.addDownload({ url: "http://indexer.local/bad.nzb", title: "Broken NZB" })
    ).resolves.toEqual({
      success: false,
      message: "HTTP 503: No error details",
    });

    safeFetchMock.mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
    } as Response);
    fetchWithFallbackSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: true, nzo_ids: ["sab-1"] }),
    } as Response);
    await expect(
      client.addDownload({ url: "http://indexer.local/good.nzb", title: "Good NZB" })
    ).resolves.toEqual({
      success: true,
      id: "sab-1",
      message: "NZB added successfully",
    });

    safeFetchMock.mockRejectedValueOnce("boom");
    await expect(
      client.addDownload({ url: "http://indexer.local/throw.nzb", title: "Thrown NZB" })
    ).resolves.toEqual({
      success: false,
      message: "Failed to add NZB to SABnzbd: Unknown error",
    });
  });

  it.each([
    { requestCategory: undefined, configuredCategory: "my-games", expectedCategory: "my-games" },
    { requestCategory: "", configuredCategory: "my-games", expectedCategory: "my-games" },
    { requestCategory: "one-off", configuredCategory: "my-games", expectedCategory: "one-off" },
    { requestCategory: undefined, configuredCategory: null, expectedCategory: "games" },
    { requestCategory: undefined, configuredCategory: "", expectedCategory: "games" },
  ])(
    "sends SABnzbd category $expectedCategory for request=$requestCategory and configured=$configuredCategory",
    async ({ requestCategory, configuredCategory, expectedCategory }) => {
      safeFetchMock
        .mockResolvedValueOnce(new Response("nzb"))
        .mockResolvedValueOnce(Response.json({ status: true, nzo_ids: ["sab-category"] }));
      const client = new SABnzbdClient(createDownloader({ category: configuredCategory }));

      const result = await client.addDownload({
        url: "http://indexer.local/game.nzb",
        title: "Game",
        category: requestCategory,
      });

      expect(result).toMatchObject({ success: true, id: "sab-category" });
      const [url, options] = safeFetchMock.mock.calls[1];
      const params = new URL(url).searchParams;
      expect(params.get("mode")).toBe("addfile");
      expect(params.get("cat")).toBe(expectedCategory);
      expect(options.method).toBe("POST");
    }
  );

  it("passes the request password, falling back to the downloader's default archive password", async () => {
    safeFetchMock.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
    } as Response);

    const addfileOk = {
      ok: true,
      json: async () => ({ status: true, nzo_ids: ["sab-pw"] }),
    } as Response;

    // Asserts a single addDownload call against the given expected password matcher,
    // reusing one client/spy across sequential calls when reuseSpy is passed.
    const expectPasswordInRequest = async (
      client: InstanceType<typeof SABnzbdClient>,
      request: Parameters<InstanceType<typeof SABnzbdClient>["addDownload"]>[0],
      expectedPassword: string | undefined,
      reuseSpy?: ReturnType<typeof spyOnFetchWithFallback>
    ) => {
      const spy = reuseSpy ?? spyOnFetchWithFallback(client);
      spy.mockResolvedValueOnce(addfileOk);
      await client.addDownload(request);
      expect(spy).toHaveBeenCalledWith(
        expectedPassword
          ? expect.stringContaining(`password=${expectedPassword}`)
          : expect.not.stringContaining("password="),
        expect.anything(),
        // A request carrying a password must disable the insecure-cert fallback,
        // never silently downgrade transport security for a credential.
        !expectedPassword
      );
      return spy;
    };

    // Per-request password wins over the downloader's default. Uses SSL so the
    // password isn't blocked by the plain-HTTP guard tested separately below.
    const withDefault = new SABnzbdClient(
      createDownloader({ useSsl: true, settings: JSON.stringify({ archivePassword: "404" }) })
    );
    const withDefaultSpy = await expectPasswordInRequest(
      withDefault,
      { url: "http://indexer.local/g4u.nzb", title: "G4U Release", password: "override" },
      "override"
    );
    // Falls back to the downloader's default archive password when none is given per-request.
    await expectPasswordInRequest(
      withDefault,
      { url: "http://indexer.local/g4u.nzb", title: "G4U Release" },
      "404",
      withDefaultSpy
    );

    // No password configured anywhere — omitted from the request.
    await expectPasswordInRequest(
      new SABnzbdClient(createDownloader()),
      { url: "http://indexer.local/plain.nzb", title: "Plain NZB" },
      undefined
    );

    // Malformed settings JSON is tolerated and treated as no default password.
    await expectPasswordInRequest(
      new SABnzbdClient(createDownloader({ settings: "not-json" })),
      { url: "http://indexer.local/plain.nzb", title: "Plain NZB" },
      undefined
    );
  });

  it("refuses to send an archive password over a plain-HTTP SABnzbd connection", async () => {
    safeFetchMock.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
    } as Response);

    const client = new SABnzbdClient(createDownloader({ useSsl: false, allowInsecureLan: false }));
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);

    const result = await client.addDownload({
      url: "http://indexer.local/g4u.nzb",
      title: "G4U Release",
      password: "404",
    });

    expect(result).toEqual({
      success: false,
      message:
        "Refusing to send the archive password over an insecure connection. Enable SSL for this SABnzbd downloader, turn on 'Allow insecure LAN', or remove the archive password.",
    });
    expect(fetchWithFallbackSpy).not.toHaveBeenCalled();
  });

  it("requires HTTPS on every hop (rejecting an insecure redirect) whenever a credential travels with the request", async () => {
    safeFetchMock.mockImplementation(async (_url: string, options: RequestInit = {}) => {
      if (options.method !== "POST") {
        return {
          ok: true,
          arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ status: true, nzo_ids: ["sab-https"] }),
      } as Response;
    });

    const client = new SABnzbdClient(createDownloader({ useSsl: true }));
    await client.addDownload({
      url: "http://indexer.local/g4u.nzb",
      title: "G4U Release",
      password: "404",
    });
    const [, postOptionsWithPassword] = safeFetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit)?.method === "POST"
    ) as [string, RequestInit & { requireHttps?: boolean }];
    expect(postOptionsWithPassword.requireHttps).toBe(true);

    // No password this time, but the downloader is still configured for TLS, so the
    // request URL still carries the API key -- a downgrade redirect must still be
    // rejected to keep that credential from leaking too.
    safeFetchMock.mockClear();
    await client.addDownload({ url: "http://indexer.local/plain.nzb", title: "Plain NZB" });
    const [, postOptionsWithApiKeyOnly] = safeFetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit)?.method === "POST"
    ) as [string, RequestInit & { requireHttps?: boolean }];
    expect(postOptionsWithApiKeyOnly.requireHttps).toBe(true);

    // Neither a password nor an API key travels with this request (no username
    // configured, and the connection isn't TLS), so there's nothing to protect
    // from a downgrade redirect.
    safeFetchMock.mockClear();
    const plainClient = new SABnzbdClient(createDownloader({ useSsl: false, username: null }));
    await plainClient.addDownload({ url: "http://indexer.local/plain.nzb", title: "Plain NZB" });
    const [, postOptionsWithoutCredentials] = safeFetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit)?.method === "POST"
    ) as [string, RequestInit & { requireHttps?: boolean }];
    expect(postOptionsWithoutCredentials.requireHttps).toBe(false);

    // Plain HTTP with the insecure-LAN opt-in: the archive password goes out, and the
    // HTTPS pin must not reject the request itself.
    safeFetchMock.mockClear();
    const insecureLanClient = new SABnzbdClient(
      createDownloader({ useSsl: false, allowInsecureLan: true })
    );
    const insecureLanResult = await insecureLanClient.addDownload({
      url: "http://indexer.local/g4u.nzb",
      title: "G4U Release",
      password: "404",
    });
    expect(insecureLanResult.success).toBe(true);
    const [, postOptionsInsecureLan] = safeFetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit)?.method === "POST"
    ) as [string, RequestInit & { requireHttps?: boolean }];
    expect(postOptionsInsecureLan.requireHttps).toBe(false);
  });

  it("does not downgrade to the insecure self-signed-cert fallback when a password is sent", async () => {
    safeFetchMock.mockImplementation(async (_url: string, options: RequestInit = {}) => {
      // The NZB content fetch (no method override) should succeed normally; only the
      // addfile POST needs to hit the self-signed-cert failure this test is probing.
      if (options.method !== "POST") {
        return {
          ok: true,
          arrayBuffer: async () => new TextEncoder().encode("nzb").buffer,
        } as Response;
      }
      // A recognized cause.code is required for doFetchWithFallback to treat this
      // as an SSL error at all -- without it, the test would pass even if the
      // allowInsecureFallback guard it's probing were removed entirely.
      const error = new Error("self-signed certificate") as Error & { cause?: { code: string } };
      error.cause = { code: "DEPTH_ZERO_SELF_SIGNED_CERT" };
      throw error;
    });

    // allowSelfSignedCertificate must be on too, or the SSL-error branch returns
    // before ever consulting allowInsecureFallback (see downloaders_sabnzbd_tls.test.ts).
    const client = new SABnzbdClient(
      createDownloader({ useSsl: true, allowSelfSignedCertificate: true })
    );
    const fetchInsecureSpy = vi.spyOn(
      client as unknown as { fetchInsecure: (...args: unknown[]) => Promise<Response> },
      "fetchInsecure"
    );

    await expect(
      client.addDownload({
        url: "http://indexer.local/g4u.nzb",
        title: "G4U Release",
        password: "404",
      })
    ).resolves.toEqual({
      success: false,
      message: "Failed to add NZB to SABnzbd: self-signed certificate",
    });
    expect(fetchInsecureSpy).not.toHaveBeenCalled();
  });

  it("covers queue/history status variants, details fallbacks, and control error branches", async () => {
    const client = new SABnzbdClient(createDownloader({ category: "games" }));
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
      getFromHistory(id: string): Promise<unknown>;
      getDownloadStatus(id: string): Promise<unknown>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    fetchWithFallbackSpy.mockResolvedValueOnce(
      queueResponse([
        {
          nzo_id: "repair",
          filename: "Repair NZB",
          status: "Repairing",
          percentage: "50",
          mb: "10",
          mbleft: "5",
          timeleft: "0:01:00",
          cat: "games",
          avg_age: "2",
        },
      ])
    );
    await expect(client.getDownloadStatus("repair")).resolves.toMatchObject({
      status: "repairing",
      repairStatus: "repairing",
    });

    fetchWithFallbackSpy.mockResolvedValueOnce(
      queueResponse([
        {
          nzo_id: "fetching",
          filename: "Fetching NZB",
          status: "Fetching",
          percentage: "10",
          mb: "10",
          mbleft: "9",
          timeleft: "unknown",
          cat: "games",
          avg_age: "2",
        },
      ])
    );
    await expect(client.getDownloadStatus("fetching")).resolves.toMatchObject({
      status: "downloading",
    });

    fetchWithFallbackSpy.mockResolvedValueOnce(
      queueResponse([
        {
          nzo_id: "paused",
          filename: "Paused NZB",
          status: "Paused",
          percentage: "0",
          mb: "10",
          mbleft: "10",
          timeleft: "unknown",
          cat: "games",
          avg_age: "2",
        },
      ])
    );
    await expect(client.getDownloadStatus("paused")).resolves.toMatchObject({
      status: "paused",
    });

    fetchWithFallbackSpy.mockResolvedValueOnce(
      queueResponse([
        {
          nzo_id: "failed",
          filename: "Failed NZB",
          status: "Failed",
          percentage: "10",
          mb: "10",
          mbleft: "9",
          timeleft: "unknown",
          cat: "games",
          avg_age: "2",
        },
      ])
    );
    await expect(client.getDownloadStatus("failed")).resolves.toMatchObject({
      status: "error",
      repairStatus: "failed",
    });

    fetchWithFallbackSpy.mockResolvedValueOnce(
      queueResponse([
        {
          nzo_id: "weird",
          filename: "Weird NZB",
          status: "SomethingElse",
          percentage: "5",
          mb: "10",
          mbleft: "9.5",
          timeleft: "unknown",
          cat: "games",
          avg_age: "2",
        },
      ])
    );
    await expect(client.getDownloadStatus("weird")).resolves.toMatchObject({
      status: "downloading",
    });

    fetchWithFallbackSpy.mockRejectedValueOnce(new Error("queue broke"));
    await expect(client.getDownloadStatus("broken")).resolves.toBeNull();

    fetchWithFallbackSpy
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "completed",
            name: "Completed NZB",
            status: "Completed",
            fail_message: "",
            path: "/downloads/completed",
            size: "1 GB",
            bytes: 1024,
            category: "games",
          },
        ])
      )
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "failed-history",
            name: "Failed History",
            status: "Failed",
            fail_message: "par2 failed",
            path: "/downloads/failed",
            size: "1 GB",
            bytes: 2048,
            category: "games",
          },
        ])
      )
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "paused-history",
            name: "Paused History",
            status: "Queued",
            fail_message: "",
            path: "/downloads/paused",
            size: "1 GB",
            bytes: 4096,
            category: "games",
          },
        ])
      )
      // Fully exhausted: archive=false/true × useFilter=true/false, all empty.
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      // A request failure on one combo doesn't abort the remaining ones.
      .mockRejectedValueOnce(new Error("history broke"))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(privateClient.getFromHistory("completed")).resolves.toMatchObject({
      status: "completed",
      repairStatus: "good",
      unpackStatus: "completed",
    });
    await expect(privateClient.getFromHistory("failed-history")).resolves.toMatchObject({
      status: "error",
      repairStatus: "failed",
      error: "par2 failed",
    });
    await expect(privateClient.getFromHistory("paused-history")).resolves.toMatchObject({
      status: "paused",
      progress: 0,
    });
    await expect(privateClient.getFromHistory("missing-history")).resolves.toBeNull();
    await expect(privateClient.getFromHistory("history-error")).resolves.toBeNull();

    const statusSpy = vi.spyOn(privateClient, "getDownloadStatus").mockResolvedValueOnce(null);
    await expect(client.getDownloadDetails("missing")).resolves.toBeNull();
    statusSpy.mockRestore();

    fetchWithFallbackSpy.mockRejectedValueOnce("pause boom");
    await expect(client.pauseDownload("sab-1")).resolves.toEqual({
      success: false,
      message: "Unknown error",
    });

    fetchWithFallbackSpy.mockRejectedValueOnce(new Error("space boom"));
    await expect(client.getFreeSpace()).resolves.toBe(0);
  });

  it("finds a job that has aged out of active history by retrying with archive=1", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
      getFromHistory(id: string): Promise<unknown>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    // SABnzbd auto-archives jobs past its history retention limit; the archived
    // bucket is only searched when `archive=1` is explicitly requested, so the
    // first two (non-archived) attempts come back empty before the archived
    // bucket turns up the job.
    fetchWithFallbackSpy
      .mockResolvedValueOnce(historyResponse([])) // archive=false, nzo_ids filter
      .mockResolvedValueOnce(historyResponse([])) // archive=false, full scan
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "archived-job",
            name: "Archived NZB",
            status: "Failed",
            fail_message: "not enough repair blocks",
            path: "/downloads/archived-job",
            size: "1 GB",
            bytes: 1024,
            category: "games",
          },
        ])
      ); // archive=true, nzo_ids filter — found here

    await expect(privateClient.getFromHistory("archived-job")).resolves.toMatchObject({
      status: "error",
      repairStatus: "failed",
      error: "not enough repair blocks",
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(requestedUrls[0].searchParams.get("archive")).toBeNull();
    expect(requestedUrls[1].searchParams.get("archive")).toBeNull();
    expect(requestedUrls[2].searchParams.get("archive")).toBe("1");
    expect(requestedUrls[2].searchParams.get("nzo_ids")).toBe("archived-job");
  });

  it("pauses and resumes a single job via mode=queue&name=pause|resume (not global mode=pause)", async () => {
    // mode=pause / mode=resume are global queue commands that ignore `value`.
    // Per-job control must use mode=queue with name=pause|resume and value=<nzo_id>.
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);

    fetchWithFallbackSpy
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: true, nzo_ids: ["sab-1"] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: true, nzo_ids: ["sab-1"] }),
      } as Response);

    await expect(client.pauseDownload("sab-1")).resolves.toEqual({
      success: true,
      message: "NZB paused",
    });
    await expect(client.resumeDownload("sab-1")).resolves.toEqual({
      success: true,
      message: "NZB resumed",
    });

    const [pauseUrl, resumeUrl] = fetchWithFallbackSpy.mock.calls.map(
      ([url]) => new URL(url as string)
    );
    expect(pauseUrl.searchParams.get("mode")).toBe("queue");
    expect(pauseUrl.searchParams.get("name")).toBe("pause");
    expect(pauseUrl.searchParams.get("value")).toBe("sab-1");
    expect(resumeUrl.searchParams.get("mode")).toBe("queue");
    expect(resumeUrl.searchParams.get("name")).toBe("resume");
    expect(resumeUrl.searchParams.get("value")).toBe("sab-1");
  });

  it("finds a non-archived job the nzo_ids filter misses by falling back to a large unfiltered page", async () => {
    // Real-world case: SABnzbd's `nzo_ids` filter can come back empty for a job
    // that's genuinely present (non-archived) in history, and an unfiltered
    // request without an explicit `limit` is silently capped at the user's
    // configured history_limit -- so a job older than that cap is missed too.
    // The fallback must ask for a large page explicitly.
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
      getFromHistory(id: string): Promise<unknown>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    fetchWithFallbackSpy
      .mockResolvedValueOnce(historyResponse([])) // archive=false, nzo_ids filter -- misses despite the job existing
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "SABnzbd_nzo_drs3t8_e",
            name: "Kingdoms.of.Amalur.Reckoning.Legend.of.Dead.Kel.DLC-SKIDROW",
            status: "Failed",
            fail_message: "Repair failed, not enough repair blocks (15 short)",
            path: "/downloads/incomplete/Kingdoms.of.Amalur.Reckoning.Legend.of.Dead.Kel.DLC-SKIDROW",
            size: "972.9 MB",
            bytes: 1020178128,
            category: "games",
          },
        ])
      ); // archive=false, full scan with explicit limit -- found here

    await expect(privateClient.getFromHistory("SABnzbd_nzo_drs3t8_e")).resolves.toMatchObject({
      status: "error",
      repairStatus: "failed",
      error: "Repair failed, not enough repair blocks (15 short)",
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(requestedUrls[0].searchParams.get("nzo_ids")).toBe("SABnzbd_nzo_drs3t8_e");
    expect(requestedUrls[0].searchParams.get("limit")).toBeNull();
    expect(requestedUrls[1].searchParams.get("nzo_ids")).toBeNull();
    expect(requestedUrls[1].searchParams.get("limit")).toBe("1000");
  });

  it("derives downloadDir from storage for both folder and single-file history entries", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    fetchWithFallbackSpy
      .mockResolvedValueOnce(
        queueResponse([
          {
            nzo_id: "job-folder",
            filename: "Aethus.v1.036-ElAmigos",
            status: "Completed",
            percentage: "100",
            mb: "10",
            mbleft: "0",
            timeleft: "0:00:00",
            cat: "games",
            avg_age: "2",
          },
        ])
      )
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "job-folder",
            name: "Aethus.v1.036-ElAmigos",
            status: "Completed",
            fail_message: "",
            path: "/downloads/incomplete/Aethus.v1.036-ElAmigos",
            storage: "/downloads/complete/Aethus.v1.036-ElAmigos",
            size: "1 GB",
            bytes: 1024,
            category: "games",
          },
        ])
      )
      .mockResolvedValueOnce(
        queueResponse([
          {
            nzo_id: "job-file",
            filename: "Baldurs.Gate.3.Deluxe.Edition.v6931813.MULTi15-ElAmigos",
            status: "Completed",
            percentage: "100",
            mb: "10",
            mbleft: "0",
            timeleft: "0:00:00",
            cat: "games",
            avg_age: "2",
          },
        ])
      )
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "job-file",
            name: "Baldurs.Gate.3.Deluxe.Edition.v6931813.MULTi15-ElAmigos",
            status: "Completed",
            fail_message: "",
            path: "/downloads/incomplete/Baldurs.Gate.3.Deluxe.Edition.v6931813.MULTi15-ElAmigos",
            storage:
              "/downloads/complete/Baldurs.Gate.3.Deluxe.Edition.v6931813.MULTi15-ElAmigos/Baldurs Gate 3.iso",
            size: "1 GB",
            bytes: 2048,
            category: "games",
          },
        ])
      );

    await expect(client.getDownloadDetails("job-folder")).resolves.toMatchObject({
      downloadDir: "/downloads/complete/Aethus.v1.036-ElAmigos",
    });
    await expect(client.getDownloadDetails("job-file")).resolves.toMatchObject({
      downloadDir: "/downloads/complete/Baldurs.Gate.3.Deluxe.Edition.v6931813.MULTi15-ElAmigos",
    });
  });

  it("uses the job folder for a single-file job when the SABnzbd folders are not named incomplete/complete", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");
    const slot = (id: string, storage: string) => ({
      nzo_id: id,
      name: "Some.Game-GROUP",
      status: "Completed",
      fail_message: "",
      path: "/downloads/intermediate/Some.Game-GROUP",
      storage,
      size: "1 GB",
      bytes: 1024,
      category: "games",
    });
    const queued = (id: string) =>
      queueResponse([
        {
          nzo_id: id,
          filename: "Some.Game-GROUP",
          status: "Completed",
          percentage: "100",
          mb: "10",
          mbleft: "0",
          timeleft: "0:00:00",
          cat: "games",
          avg_age: "2",
        },
      ]);

    fetchWithFallbackSpy
      .mockResolvedValueOnce(queued("single"))
      .mockResolvedValueOnce(
        historyResponse([slot("single", "/downloads/completed/Some.Game-GROUP/Some.Game.v1.0.iso")])
      )
      .mockResolvedValueOnce(queued("folder"))
      .mockResolvedValueOnce(
        historyResponse([slot("folder", "/downloads/completed/Some.Game-GROUP")])
      );

    await expect(client.getDownloadDetails("single")).resolves.toMatchObject({
      downloadDir: "/downloads/completed/Some.Game-GROUP",
    });
    // A job folder as `storage` is kept as it is
    await expect(client.getDownloadDetails("folder")).resolves.toMatchObject({
      downloadDir: "/downloads/completed/Some.Game-GROUP",
    });
  });

  it("resolves the completed directory for Windows backslash-delimited history paths", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    fetchWithFallbackSpy
      .mockResolvedValueOnce(
        queueResponse([
          {
            nzo_id: "job-windows",
            filename: "Aethus.v1.036-ElAmigos",
            status: "Completed",
            percentage: "100",
            mb: "10",
            mbleft: "0",
            timeleft: "0:00:00",
            cat: "games",
            avg_age: "2",
          },
        ])
      )
      .mockResolvedValueOnce(
        historyResponse([
          {
            nzo_id: "job-windows",
            name: "Aethus.v1.036-ElAmigos",
            status: "Completed",
            fail_message: "",
            path: "C:\\downloads\\incomplete\\Aethus.v1.036-ElAmigos",
            storage: "C:\\downloads\\complete\\Aethus.v1.036-ElAmigos\\Aethus.iso",
            size: "1 GB",
            bytes: 1024,
            category: "games",
          },
        ])
      );

    await expect(client.getDownloadDetails("job-windows")).resolves.toMatchObject({
      downloadDir: "C:\\downloads\\complete\\Aethus.v1.036-ElAmigos",
    });
  });

  it("swallows errors into null by default but rethrows when throwOnError is requested", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    // Default behavior (no options) is unchanged: swallow to null.
    fetchWithFallbackSpy.mockRejectedValueOnce(new Error("queue unreachable"));
    await expect(client.getDownloadStatus("some-id")).resolves.toBeNull();

    // With throwOnError, a failure fetching the queue itself rethrows.
    fetchWithFallbackSpy.mockRejectedValueOnce(new Error("queue unreachable"));
    await expect(client.getDownloadStatus("some-id", { throwOnError: true })).rejects.toThrow(
      "queue unreachable"
    );
  });

  it("rethrows from the history fallback with throwOnError only when every attempt failed to get a response", async () => {
    const client = new SABnzbdClient(createDownloader());
    const privateClient = client as unknown as {
      fetchWithFallback(url: string, options?: RequestInit): Promise<Response>;
      getFromHistory(id: string, options?: { throwOnError?: boolean }): Promise<unknown>;
    };
    const fetchWithFallbackSpy = vi.spyOn(privateClient, "fetchWithFallback");

    // Not in queue, and every one of the 4 history attempts (archive x
    // useFilter) throws -- we never got a clean response from SABnzbd at
    // all, so this must be surfaced as an error, not a false "not found".
    fetchWithFallbackSpy
      .mockResolvedValueOnce(queueResponse([]))
      .mockRejectedValueOnce(new Error("history unreachable"))
      .mockRejectedValueOnce(new Error("history unreachable"))
      .mockRejectedValueOnce(new Error("history unreachable"))
      .mockRejectedValueOnce(new Error("history unreachable"));

    await expect(
      client.getDownloadStatus("unreachable-id", { throwOnError: true })
    ).rejects.toThrow("history unreachable");

    // But if at least one attempt got a clean (even empty) response, that's
    // a confirmed "not found" -- still resolves to null even with throwOnError.
    fetchWithFallbackSpy
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));
    await expect(
      privateClient.getFromHistory("confirmed-missing", { throwOnError: true })
    ).resolves.toBeNull();
  });

  const historySlot = (
    id: string,
    status: string,
    paths: { path?: string; storage?: string } = {}
  ) => ({
    nzo_id: id,
    name: "Game",
    status,
    fail_message: "",
    path: paths.path ?? "/incomplete/Game",
    storage: paths.storage ?? "/complete/Game",
    size: "1 GB",
    bytes: 1,
    category: "games",
    download_time: 1,
    completed: 1,
    action_line: "",
    stage_log: [],
  });

  it("reports that completed files remain when history delete cannot remove them", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_done";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Completed")]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: SABnzbdClient.COMPLETED_FILES_REMAIN,
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0].searchParams.get("mode")).toBe("queue");
    expect(requestedUrls[0].searchParams.get("name")).toBe("delete");
    expect(requestedUrls[0].searchParams.get("del_files")).toBe("1");
    expect(requestedUrls[1].searchParams.get("mode")).toBe("history");
    expect(requestedUrls[1].searchParams.get("name")).toBeNull();
    expect(requestedUrls[1].searchParams.get("nzo_ids")).toBe(id);
    expect(
      requestedUrls.some(
        (url) =>
          url.searchParams.get("name") === "delete" && url.searchParams.get("mode") === "history"
      )
    ).toBe(false);
  });

  it("reports that a failed job's completed output remains", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_script_failed";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Failed")]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: SABnzbdClient.FAILED_OUTPUT_REMAINS,
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(
      requestedUrls.some(
        (url) =>
          url.searchParams.get("name") === "delete" && url.searchParams.get("mode") === "history"
      )
    ).toBe(false);
  });

  it("deletes incomplete files for a failed history job when deleteFiles is set", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_failed";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(
        historyResponse([
          historySlot(id, "Failed", { path: "/incomplete/Game", storage: "/incomplete/Game/" }),
        ])
      )
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response);

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(requestedUrls[2].searchParams.get("mode")).toBe("history");
    expect(requestedUrls[2].searchParams.get("name")).toBe("delete");
    expect(requestedUrls[2].searchParams.get("value")).toBe(id);
    expect(requestedUrls[2].searchParams.get("del_files")).toBe("1");
  });

  it("deletes a failed job whose storage file is inside the incomplete folder", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_inside";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(
        historyResponse([
          historySlot(id, "Failed", {
            path: "D:\\incomplete\\Game",
            storage: "D:\\incomplete\\Game\\setup.exe",
          }),
        ])
      )
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response);

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });
  });

  it.each([
    ["no storage", { storage: "" }],
    [
      "a Windows incomplete folder",
      { path: "C:\\sab\\incomplete\\Game", storage: "C:\\sab\\incomplete\\Game\\Game.iso" },
    ],
  ])("deletes a failed job with %s", async (_label, paths) => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_failed";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Failed", paths)]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response);

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });
    expect(
      new URL(fetchWithFallbackSpy.mock.calls[2][0] as string).searchParams.get("del_files")
    ).toBe("1");
  });

  it("deletes a job still waiting for post-processing with its files", async () => {
    // PostProcessor.delete() purges a Queued job's data with del_files=1.
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_waiting";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      // A purged job has no database row yet, so it is gone from history.
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });
    const del = new URL(fetchWithFallbackSpy.mock.calls[2][0] as string).searchParams;
    expect(del.get("mode")).toBe("history");
    expect(del.get("del_files")).toBe("1");
  });

  it("does not report a queued job as removed when it started post-processing first", async () => {
    // SABnzbd answers status true but PostProcessor.delete() leaves an active job alone.
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_raced";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Extracting", { storage: "" })]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd is still post-processing this job (Extracting). It was not removed.",
    });
  });

  it("does not report a queued job as removed when the check after the delete cannot reach SABnzbd", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_unknown";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockRejectedValue(new Error("connection refused"));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when only the archive lookups answered", async () => {
    // A job that started post-processing can only be in active history.
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_active_down";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when the full active scan fails after an empty filtered lookup", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_filter_only";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when the full active scan has no slots list", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_filter_malformed";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ history: {} }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when the full active scan returns non-array slots", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_slots_object";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ history: { slots: {} } }),
      } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when the full active scan has a null slot", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_null_slot";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ history: { slots: [null] } }),
      } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when the full active scan returns a full page", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_full_page";
    const fullPage = Array.from({ length: 1000 }, (_, i) =>
      historySlot(`SABnzbd_nzo_other_${i}`, "Completed", { storage: "" })
    );

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse(fullPage))
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it("does not report a queued job as removed when active history has no slots list", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_pp_malformed";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Queued", { storage: "" })]))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ history: {} }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ history: {} }) } as Response)
      .mockResolvedValueOnce(historyResponse([]))
      .mockResolvedValueOnce(historyResponse([]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
    });
  });

  it.each(["Verifying", "Repairing", "Extracting", "Moving", "Running", "QuickCheck"])(
    "reports a job that is %s as still post-processing and does not delete it",
    async (status) => {
      const client = new SABnzbdClient(createDownloader());
      const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
      const id = "SABnzbd_nzo_pp_busy";

      fetchWithFallbackSpy
        .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
        .mockResolvedValueOnce(historyResponse([historySlot(id, status)]));

      await expect(client.removeDownload(id, true)).resolves.toEqual({
        success: false,
        message: `SABnzbd is still post-processing this job (${status}). It was not removed.`,
      });
      expect(fetchWithFallbackSpy).toHaveBeenCalledTimes(2);
    }
  );

  it("reports the real status of any other job it cannot remove", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const id = "SABnzbd_nzo_odd";

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(historyResponse([historySlot(id, "Deleted")]));

    await expect(client.removeDownload(id, true)).resolves.toEqual({
      success: false,
      message: "SABnzbd did not remove this job (status: Deleted).",
    });
    expect(fetchWithFallbackSpy).toHaveBeenCalledTimes(2);
  });

  it("removes a finished job from history without deleting files when deleteFiles is false", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);

    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: true }) } as Response);

    await expect(client.removeDownload("SABnzbd_nzo_done", false)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });

    const requestedUrls = fetchWithFallbackSpy.mock.calls.map(([url]) => new URL(url as string));
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1].searchParams.get("mode")).toBe("history");
    expect(requestedUrls[1].searchParams.get("name")).toBe("delete");
    expect(requestedUrls[1].searchParams.get("del_files")).toBeNull();
  });

  it("leaves del_files off and skips history when the queue delete succeeds", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    fetchWithFallbackSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: true }),
    } as Response);

    await expect(client.removeDownload("SABnzbd_nzo_queue")).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });

    expect(fetchWithFallbackSpy).toHaveBeenCalledTimes(1);
    const url = new URL(fetchWithFallbackSpy.mock.calls[0][0] as string);
    expect(url.searchParams.get("mode")).toBe("queue");
    expect(url.searchParams.get("del_files")).toBeNull();
  });

  it("sends del_files on a queue delete and does not fall back when that succeeds", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    fetchWithFallbackSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: true }),
    } as Response);

    await expect(client.removeDownload("SABnzbd_nzo_queue", true)).resolves.toEqual({
      success: true,
      message: "NZB removed",
    });

    expect(fetchWithFallbackSpy).toHaveBeenCalledTimes(1);
    const url = new URL(fetchWithFallbackSpy.mock.calls[0][0] as string);
    expect(url.searchParams.get("mode")).toBe("queue");
    expect(url.searchParams.get("del_files")).toBe("1");
  });

  it("reports failure when the job is in neither the queue nor history", async () => {
    const client = new SABnzbdClient(createDownloader());
    const fetchWithFallbackSpy = spyOnFetchWithFallback(client);
    const missing = { ok: true, json: async () => ({}) } as Response;
    fetchWithFallbackSpy
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: false }) } as Response)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing);

    await expect(client.removeDownload("missing", true)).resolves.toEqual({
      success: false,
      message: "Failed to remove NZB",
    });

    const deletes = fetchWithFallbackSpy.mock.calls.filter(([url]) => {
      const params = new URL(url as string).searchParams;
      return params.get("name") === "delete";
    });
    expect(deletes).toHaveLength(1);
    expect(new URL(deletes[0][0] as string).searchParams.get("mode")).toBe("queue");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { store, mockStorage, safeFetchMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockStorage: {
      getSystemConfig: vi.fn(async (key: string) => store.get(key)),
      getSystemConfigs: vi.fn(async (keys: string[]) => keys.map((key) => store.get(key))),
      setSystemConfigBatch: vi.fn(async (entries: { key: string; value: string }[]) => {
        for (const { key, value } of entries) store.set(key, value);
      }),
    },
    safeFetchMock: vi.fn(),
  };
});

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../ssrf.js", () => ({ safeFetch: safeFetchMock }));
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (value: string) => `enc:${value}`,
  decryptCredential: async (value: string) => {
    if (value.startsWith("bad:")) throw new Error("wrong key");
    return value.replace(/^enc:/, "");
  },
}));
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import {
  gaseousClient,
  readGaseousSettings,
  requestGaseousScanAfterImport,
  writeGaseousSettings,
} from "../gaseous.js";
import { gaseousRouter } from "../routes/gaseous.js";

const CREDS = { url: "http://gaseous.lan:5198", username: "admin@x.io", password: "pw" };

function loginOk(cookie = "Gaseous.Auth=abc; path=/; httponly") {
  const headers = new Headers({ "content-type": "application/json" });
  headers.append("set-cookie", cookie);
  return new Response(JSON.stringify({ success: true }), { status: 200, headers });
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function configure(values: Record<string, string> = {}) {
  store.clear();
  const base: Record<string, string> = {
    enabled: "true",
    url: "http://gaseous.lan:5198/",
    username: "admin@x.io",
    password: "enc:pw",
    libraryId: "",
    scanAfterImport: "true",
  };
  for (const [key, value] of Object.entries({ ...base, ...values }))
    store.set(`gaseous.${key}`, value);
}

let n = 0;
beforeEach(() => {
  vi.resetAllMocks();
  store.clear();
  // A distinct account per test keeps the module's session cache from leaking between tests.
  CREDS.username = `admin${n++}@x.io`;
});

describe("Gaseous settings", () => {
  it("defaults, trims the URL and encrypts the password", async () => {
    expect(await readGaseousSettings()).toMatchObject({
      enabled: false,
      url: "",
      password: null,
      libraryId: "",
      scanAfterImport: true,
    });
    await writeGaseousSettings({ enabled: true, url: " http://g:5198// ", password: "secret" });
    expect(store.get("gaseous.password")).toBe("enc:secret");
    expect(await readGaseousSettings()).toMatchObject({
      enabled: true,
      url: "http://g:5198",
      password: "secret",
    });
  });
});

describe("client", () => {
  it("logs in, then scans the chosen library with the session cookie", async () => {
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(gaseousClient.scan(CREDS, "3")).resolves.toBe(1);
    const [loginUrl, loginInit] = safeFetchMock.mock.calls[0];
    expect(loginUrl).toBe("http://gaseous.lan:5198/api/v1.1/Account/Login");
    expect(JSON.parse(loginInit.body)).toMatchObject({ email: CREDS.username, password: "pw" });
    const [scanUrl, scanInit] = safeFetchMock.mock.calls[1];
    expect(scanUrl).toBe("http://gaseous.lan:5198/api/v1.1/Library/3/Scan");
    expect(scanInit.method).toBe("POST");
    expect(scanInit.headers.Cookie).toBe("Gaseous.Auth=abc");
    expect(scanInit.timeoutMs).toBe(15_000);
  });

  it("lists the IGDB ids across pages, ignoring other metadata sources", async () => {
    const page1 = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, metadataSource: 1 }));
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(json({ games: page1 }))
      .mockResolvedValueOnce(
        json({
          games: [
            { id: 9001, metadataSource: "IGDB" },
            { id: 9002, metadataSource: 2 },
            { id: null, metadataSource: 1 },
          ],
        })
      )
      .mockResolvedValueOnce(json({ games: [] }));
    const ids = await gaseousClient.listIgdbIds(CREDS);
    expect(ids.size).toBe(501);
    expect(ids.has(9001)).toBe(true);
    expect(ids.has(9002)).toBe(false);
    const [url, init] = safeFetchMock.mock.calls[2];
    expect(url).toContain("/api/v1.1/Games?pageNumber=2&pageSize=500");
    expect(init.method).toBe("POST");
  });

  it("keeps paging when the server caps the page size below the one asked for", async () => {
    const page = (from: number) =>
      json({ games: Array.from({ length: 100 }, (_, i) => ({ id: from + i, metadataSource: 1 })) });
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(page(1))
      .mockResolvedValueOnce(page(101))
      .mockResolvedValueOnce(json({ games: [] }));
    expect((await gaseousClient.listIgdbIds(CREDS)).size).toBe(200);
  });

  it("stops when a server ignores paging and repeats the same page", async () => {
    const same = () =>
      json({ games: Array.from({ length: 500 }, (_, i) => ({ id: i + 1, metadataSource: 1 })) });
    safeFetchMock.mockResolvedValueOnce(loginOk()).mockImplementation(async () => same());
    expect((await gaseousClient.listIgdbIds(CREDS)).size).toBe(500);
    expect(safeFetchMock).toHaveBeenCalledTimes(3); // login + page 1 + the repeated page
  });

  it("returns an empty set for an empty library", async () => {
    safeFetchMock.mockResolvedValueOnce(loginOk()).mockResolvedValueOnce(json({ games: [] }));
    expect((await gaseousClient.listIgdbIds(CREDS)).size).toBe(0);
  });

  it("refuses an unreadable answer, also on a later page, instead of returning part of the list", async () => {
    safeFetchMock.mockResolvedValueOnce(loginOk()).mockResolvedValueOnce(json({ games: null }));
    await expect(gaseousClient.listIgdbIds(CREDS)).rejects.toThrow(/cannot read/);
    const page1 = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, metadataSource: 1 }));
    safeFetchMock
      .mockResolvedValueOnce(json({ games: page1 }))
      .mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    await expect(gaseousClient.listIgdbIds(CREDS)).rejects.toThrow(/cannot read/);
  });

  it("refuses an answer that is far too large", async () => {
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(
        new Response("{}", { status: 200, headers: { "content-length": String(1 << 30) } })
      );
    await expect(gaseousClient.listIgdbIds(CREDS)).rejects.toThrow(/cannot read/);
  });

  it("refuses an oversized login answer instead of skipping the two-factor check", async () => {
    safeFetchMock.mockResolvedValueOnce(
      new Response("{}", { status: 200, headers: { "content-length": String(1 << 30) } })
    );
    await expect(gaseousClient.listIgdbIds(CREDS)).rejects.toThrow(/login answer that is too large/);
  });

  it("reports a listing cut off by the page budget instead of returning it as complete", async () => {
    let page = 0;
    safeFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/Account/Login")) return loginOk();
      const base = page++ * 500;
      return json({
        games: Array.from({ length: 500 }, (_, i) => ({ id: base + i + 1, metadataSource: 1 })),
      });
    });
    await expect(gaseousClient.listIgdbIds(CREDS)).rejects.toThrow(/more games/);
  });

  it("scans every library when none is chosen, reusing one login", async () => {
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(
        json([
          { id: 1, name: "ROMs" },
          { id: 2, name: "Extra" },
        ])
      )
      .mockResolvedValue(new Response(null, { status: 200 }));
    await expect(gaseousClient.scan(CREDS, "")).resolves.toBe(2);
    const urls = safeFetchMock.mock.calls.map((call) => call[0]);
    expect(urls.filter((url) => url.endsWith("/Account/Login"))).toHaveLength(1);
    expect(urls).toContain("http://gaseous.lan:5198/api/v1.1/Library/2/Scan");
  });

  it("logs in again once when the session was rejected", async () => {
    safeFetchMock
      .mockResolvedValueOnce(loginOk("a=1"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      // The cached session has since expired on the server.
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(loginOk("a=2"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await gaseousClient.scan(CREDS, "1");
    await gaseousClient.scan(CREDS, "1");
    expect(safeFetchMock.mock.calls[4][1].headers.Cookie).toBe("a=2");
  });

  it("explains the failures a user can fix", async () => {
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(gaseousClient.listLibraries(CREDS)).rejects.toThrow(/username or password/);
    safeFetchMock.mockResolvedValueOnce(json({ requiresTwoFactor: true }));
    await expect(gaseousClient.listLibraries(CREDS)).rejects.toThrow(/two-factor/);
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(gaseousClient.listLibraries(CREDS)).rejects.toThrow(/turned off/);
    safeFetchMock.mockRejectedValueOnce(new Error("refused"));
    await expect(gaseousClient.listLibraries(CREDS)).rejects.toThrow(/Could not reach Gaseous/);
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(gaseousClient.listLibraries(CREDS)).rejects.toThrow(/administrator/);
  });

  it("reports a missing library", async () => {
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(gaseousClient.scan(CREDS, "9")).rejects.toThrow(/no library 9/);
  });
});

describe("post-import scan", () => {
  it("does nothing when disabled or switched off", async () => {
    for (const values of [{ enabled: "false" }, { scanAfterImport: "false" }]) {
      await configure(values);
      mockStorage.getSystemConfigs.mockClear();
      requestGaseousScanAfterImport();
      await vi.waitFor(() => expect(mockStorage.getSystemConfigs).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(safeFetchMock).not.toHaveBeenCalled();
    }
  });

  it("never throws when Gaseous is down", async () => {
    await configure({ username: "downuser@x.io" });
    safeFetchMock.mockRejectedValue(new Error("down"));
    requestGaseousScanAfterImport();
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
  });
});

describe("routes", () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  });
  app.use("/api/settings/gaseous", gaseousRouter);

  it("never returns the password, and keeps it when the placeholder comes back", async () => {
    await configure();
    const res = await request(app).get("/api/settings/gaseous").expect(200);
    expect(res.body.password).toBe("********");
    await request(app)
      .post("/api/settings/gaseous")
      .send({ password: "********", username: "admin@x.io", scanAfterImport: false })
      .expect(200);
    expect(store.get("gaseous.password")).toBe("enc:pw");
    // The saved password is not carried over to another account.
    await request(app)
      .post("/api/settings/gaseous")
      .send({ password: "********", username: "other@x.io" })
      .expect(400);
    await request(app)
      .post("/api/settings/gaseous/test")
      .send({ username: "other@x.io" })
      .expect(400);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("refuses to send the saved password to a different URL", async () => {
    await configure();
    await request(app).post("/api/settings/gaseous").send({ url: "http://evil:1" }).expect(400);
    await request(app)
      .post("/api/settings/gaseous/test")
      .send({ url: "http://evil:1" })
      .expect(400);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("validates input", async () => {
    await request(app).post("/api/settings/gaseous").send({ url: "ftp://x" }).expect(400);
    await request(app).post("/api/settings/gaseous").send({ libraryId: "abc" }).expect(400);
    await request(app).post("/api/settings/gaseous").send({ extra: 1 }).expect(400);
  });

  it("tests with typed credentials and returns the libraries", async () => {
    await configure({ username: "routeuser@x.io" });
    safeFetchMock
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce(json([{ id: 1, name: "ROMs" }]));
    const res = await request(app)
      .post("/api/settings/gaseous/test")
      .send({ url: "http://g.lan:5198/", username: "typed@x.io", password: "typed" })
      .expect(200);
    expect(res.body.libraries).toEqual([{ id: 1, name: "ROMs" }]);
    expect(safeFetchMock.mock.calls[0][0]).toBe("http://g.lan:5198/api/v1.1/Account/Login");
    safeFetchMock.mockRejectedValueOnce(new Error("refused"));
    await request(app)
      .post("/api/settings/gaseous/test")
      .send({ url: "http://g.lan:5198", username: "typed2@x.io", password: "typed" })
      .expect(502);
  });

  it("forgets the library id when the URL changes", async () => {
    await configure({ libraryId: "4" });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", password: "new" })
      .expect(200);
    expect(store.get("gaseous.libraryId")).toBe("");
    await configure({ libraryId: "4" });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://gaseous.lan:5198" })
      .expect(200);
    expect(store.get("gaseous.libraryId")).toBe("4");
  });

  it("forgets the library id on a URL change even when the form echoes it back", async () => {
    await configure({ libraryId: "4" });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", password: "new", libraryId: "4" })
      .expect(200)
      .expect((res) => expect(res.body.libraryId).toBe(""));
    expect(store.get("gaseous.libraryId")).toBe("");
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://third.lan:5198", password: "new", libraryId: "7" })
      .expect(200);
    expect(store.get("gaseous.libraryId")).toBe("7");
  });

  it("answers a save from the write itself and never reads settings after it", async () => {
    await configure({ libraryId: "4" });
    mockStorage.setSystemConfigBatch.mockImplementationOnce(async (entries) => {
      for (const { key, value } of entries) store.set(key, value);
      const failRead = async () => {
        throw new Error("read after write");
      };
      mockStorage.getSystemConfig.mockImplementationOnce(failRead);
      mockStorage.getSystemConfigs.mockImplementationOnce(failRead);
    });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", password: "new", libraryId: "4" })
      .expect(200)
      .expect((res) => expect(res.body).toEqual({ success: true, libraryId: "", enabled: false }));
    // The follow-up failure injections were never consumed, so nothing read after the write.
    mockStorage.getSystemConfig
      .mockReset()
      .mockImplementation(async (key: string) => store.get(key));
    mockStorage.getSystemConfigs
      .mockReset()
      .mockImplementation(async (keys: string[]) => keys.map((key) => store.get(key)));
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", libraryId: "" })
      .expect(200)
      .expect((res) => expect(res.body.libraryId).toBe(""));
    expect(store.get("gaseous.libraryId")).toBe("");
  });

  it("reads the URL and password in one query", async () => {
    await configure({});
    mockStorage.getSystemConfig.mockClear();
    mockStorage.getSystemConfigs.mockClear();
    const settings = await readGaseousSettings();
    expect(settings.url).toBe(CREDS.url);
    expect(mockStorage.getSystemConfigs).toHaveBeenCalledTimes(1);
    expect(mockStorage.getSystemConfigs.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining(["gaseous.url", "gaseous.password"])
    );
    expect(mockStorage.getSystemConfig).not.toHaveBeenCalled();
  });

  it("switches the integration off when it moves to another server", async () => {
    await configure({ enabled: true, libraryId: "4" });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", password: "new", enabled: true })
      .expect(200)
      .expect((res) => expect(res.body).toMatchObject({ enabled: false, libraryId: "" }));
    expect(store.get("gaseous.enabled")).toBe("false");
  });

  it("refuses a save made from a page loaded before the server moved", async () => {
    await configure({ enabled: "true", libraryId: "4" });
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", password: "new", enabled: true })
      .expect(200);
    // A second page still holds the old URL and the old enabled state.
    await request(app)
      .post("/api/settings/gaseous")
      .send({
        url: "http://other.lan:5198",
        password: "new",
        enabled: true,
        libraryId: "4",
        loadedUrl: "http://g.lan:5198/",
      })
      .expect(409);
    expect(store.get("gaseous.enabled")).toBe("false");
    // The same stale page without a new password is told to reload, not to retype the password.
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://g.lan:5198", password: "********", loadedUrl: "http://g.lan:5198" })
      .expect(409);
    // A page that loaded the current URL may save.
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198", enabled: true, loadedUrl: " http://other.lan:5198/ " })
      .expect(200);
    expect(store.get("gaseous.enabled")).toBe("true");
  });

  it("does not switch it off on first setup", async () => {
    store.clear();
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://g.lan:5198", password: "pw", enabled: true })
      .expect(200);
    expect(store.get("gaseous.enabled")).toBe("true");
  });

  it("still asks for the password when the stored one cannot be decrypted", async () => {
    await configure({});
    store.set("gaseous.password", "bad:cipher");
    await request(app)
      .post("/api/settings/gaseous")
      .send({ url: "http://other.lan:5198" })
      .expect(400);
  });

  it("keeps internal fields out of the settings answer", async () => {
    await configure({});
    const res = await request(app).get("/api/settings/gaseous").expect(200);
    expect(res.body).not.toHaveProperty("passwordStored");
    expect(res.body.password).toBe("********");
    store.set("gaseous.password", "bad:cipher");
    const undecryptable = await request(app).get("/api/settings/gaseous").expect(200);
    expect(undecryptable.body.password).toBe("********");
  });

  it("rejects a URL with a port but no host", async () => {
    await request(app).post("/api/settings/gaseous").send({ url: "http://:5198" }).expect(400);
  });

  it("refuses a manual scan while disabled and rejects odd URLs", async () => {
    await configure({ enabled: "false" });
    safeFetchMock.mockClear();
    await request(app).post("/api/settings/gaseous/scan").expect(409);
    expect(safeFetchMock).not.toHaveBeenCalled();
    await request(app).post("/api/settings/gaseous").send({ url: "http://g.lan/?x=1" }).expect(400);
    await request(app).post("/api/settings/gaseous").send({ url: "http://" }).expect(400);
    await request(app).post("/api/settings/gaseous/test").send({ url: "" }).expect(400);
  });
});

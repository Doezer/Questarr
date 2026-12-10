import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { DdlJob, Downloader } from "../../shared/schema.js";

const safeFetchMock = vi.fn();

vi.mock("../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const jobs = new Map<string, DdlJob>();
const usage = new Map<string, number>();
vi.mock("../storage.js", () => ({
  storage: {
    getDownloadingGameDownloads: async () =>
      [...jobs.keys()].map((downloadHash) => ({ downloaderId: "ad-1", downloadHash })),
    addDdlJob: async (job: Omit<DdlJob, "createdAt"> & { createdAt?: Date }) => {
      const created = { ...job, password: job.password ?? null, createdAt: new Date() } as DdlJob;
      jobs.set(created.id, created);
      return created;
    },
    getDdlJob: async (id: string) => jobs.get(id),
    getDdlJobsByDownloader: async (downloaderId: string) =>
      [...jobs.values()].filter((j) => j.downloaderId === downloaderId),
    deleteDdlJob: async (id: string) => void jobs.delete(id),
    addDdlHosterBytes: async (_d: string, hoster: string, _day: string, bytes: number) => {
      usage.set(hoster, (usage.get(hoster) ?? 0) + bytes);
    },
    getDdlHosterUsage: async () => Object.fromEntries(usage),
  },
}));

const { AllDebridClient } = await import("../downloaders/alldebrid.js");
const { STAGING_MARKER, stagingJobs } = await import("../downloaders/debrid-staging.js");
const { isDdlJobId } = await import("../downloaders/realdebrid.js");

const success = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ status: "success", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const failure = (code: string, message = "msg", status = 200) =>
  new Response(JSON.stringify({ status: "error", error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let stagingRoot: string;

const createDownloader = (overrides: Partial<Downloader> = {}): Downloader =>
  ({
    id: "ad-1",
    name: "AllDebrid",
    type: "alldebrid",
    enabled: true,
    priority: 3,
    password: "secret-key",
    downloadPath: stagingRoot,
    category: "games",
    settings: null,
    ...overrides,
  }) as Downloader;

const FILES: Record<string, { name: string; body: string }> = {
  "https://host.example/a": { name: "game.part1.rar", body: "AAAA" },
  "https://host.example/b": { name: "game.part2.rar", body: "BBBBBB" },
};

/** Mock AllDebrid: link/infos, link/unlock (optionally delayed), link/delayed, then the file. */
function mockAllDebrid(overrides: Record<string, () => Response> = {}) {
  safeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (overrides[url]) return overrides[url]();
    const parsed = new URL(url);
    const body = init?.body ? new URLSearchParams(String(init.body)) : new URLSearchParams();
    if (parsed.hostname === "api.alldebrid.com") {
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
      if (parsed.pathname.endsWith("/user")) {
        return success({ user: { username: "vincent", isPremium: true } });
      }
      if (parsed.pathname.endsWith("/link/infos")) {
        return success({
          infos: body.getAll("link[]").map((link) => {
            if (link.includes("nobody.example")) {
              return { link, error: { code: "LINK_HOST_NOT_SUPPORTED", message: "nope" } };
            }
            if (link.includes("dead")) {
              return { link, error: { code: "LINK_DOWN", message: "down" } };
            }
            const file = FILES[link];
            return { link, filename: file?.name, size: file?.body.length, host: "host" };
          }),
        });
      }
      if (parsed.pathname.endsWith("/link/unlock")) {
        const link = body.get("link") ?? "";
        if (link.includes("unknown-size")) {
          return success({ link: "https://dl.example/unknown", filename: "pack.zip" });
        }
        if (link.includes("boom")) {
          return success({ link: "https://dl.example/boom", filename: "boom.rar", filesize: 5 });
        }
        const file = FILES[link];
        if (link.includes("limited")) return failure("LINK_HOST_LIMIT_REACHED");
        if (!file) return failure("LINK_DOWN");
        if (link.endsWith("/b")) {
          return success({ filename: file.name, filesize: file.body.length, delayed: 77 });
        }
        return success({
          link: `https://dl.example/${encodeURIComponent(link)}`,
          filename: file.name,
          filesize: file.body.length,
        });
      }
      if (parsed.pathname.endsWith("/link/delayed")) {
        expect(body.get("id")).toBe("77");
        return success({ status: 2, link: "https://dl.example/delayed-b" });
      }
    }
    if (parsed.hostname === "dl.example") {
      if (parsed.pathname === "/unknown") return new Response("ZIPDATA!!");
      if (parsed.pathname === "/boom") return new Response("", { status: 500 });
      if (parsed.pathname === "/delayed-b")
        return new Response(FILES["https://host.example/b"]!.body);
      const link = decodeURIComponent(parsed.pathname.slice(1));
      return new Response(FILES[link]?.body ?? "", { status: FILES[link] ? 200 : 404 });
    }
    return new Response("{}", { status: 404 });
  });
}

async function waitFor<T>(fn: () => Promise<T | null | false>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
}

beforeEach(async () => {
  safeFetchMock.mockReset();
  jobs.clear();
  usage.clear();
  stagingJobs.clear();
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ad-ddl-"));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe("AllDebrid direct links", () => {
  it("unlocks every part (one of them delayed) into staging and reports completion", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "Some Game",
      links: Object.keys(FILES),
      password: "secret",
    });
    expect(added.success).toBe(true);
    expect(isDdlJobId(added.id ?? "")).toBe(true);

    const status = await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect(status).toMatchObject({ name: "Some Game", progress: 100, size: 10 });

    const dir = path.join(stagingRoot, added.id!);
    expect(await fs.readFile(path.join(dir, "game.part1.rar"), "utf8")).toBe("AAAA");
    expect(await fs.readFile(path.join(dir, "game.part2.rar"), "utf8")).toBe("BBBBBB");
    const marker = JSON.parse(await fs.readFile(path.join(dir, STAGING_MARKER), "utf8"));
    expect(marker).toMatchObject({ parts: 2, bytes: 10, archivePassword: "secret" });
    expect((await client.getAllDownloads()).map((d) => d.id)).toContain(added.id);
    expect((await client.getDownloadDetails(added.id!))?.downloadDir).toBe(dir);
  });

  it("names the failing part and never publishes completion for a partial copy", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "Some Game",
      links: ["https://host.example/a", "https://host.example/missing"],
    });
    const job = await waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null);
    await job.done;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/^Part 2\/2: /);
    await expect(fs.stat(path.join(stagingRoot, added.id!, STAGING_MARKER))).rejects.toThrow();
  });

  it("checks links with link/infos and explains each refusal", async () => {
    mockAllDebrid();
    const checks = await new AllDebridClient(createDownloader()).checkLinks([
      "https://host.example/a",
      "https://nobody.example/q",
      "https://host.example/dead",
    ]);
    expect(checks.map((c) => c.supported)).toEqual([true, false, false]);
    expect(checks[0]).toMatchObject({ filename: "game.part1.rar", filesize: 4 });
    expect(checks[1]?.error).toBe("Host not supported by AllDebrid");
    expect(checks[2]?.error).toMatch(/dead link/);
    // One call for the whole batch.
    expect(
      safeFetchMock.mock.calls.filter(([url]) => String(url).includes("/link/infos"))
    ).toHaveLength(1);
  });

  it("reports a rejected API key in plain language", async () => {
    mockAllDebrid({
      "https://api.alldebrid.com/v4/user": () => failure("AUTH_BAD_APIKEY", "bad", 401),
    });
    const result = await new AllDebridClient(createDownloader()).testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/rejected the API key/);
  });

  it("tests the connection and requires a premium account", async () => {
    mockAllDebrid();
    expect(await new AllDebridClient(createDownloader()).testConnection()).toMatchObject({
      success: true,
      message: "Connected to AllDebrid as vincent",
    });
    mockAllDebrid({
      "https://api.alldebrid.com/v4/user": () =>
        success({ user: { username: "free", isPremium: false } }),
    });
    expect((await new AllDebridClient(createDownloader()).testConnection()).success).toBe(false);
  });

  it("does not take torrents", async () => {
    const result = await new AllDebridClient(createDownloader()).addDownload({
      url: "magnet:?xt=urn:btih:abc",
      title: "T",
    });
    expect(result.success).toBe(false);
  });

  it("pauses (without using an attempt) when AllDebrid's own hoster limit is hit", async () => {
    FILES["https://limited.example/x"] = { name: "x.rar", body: "X" };
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://limited.example/x"],
    });
    const job = await waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null);
    await job.done;
    expect(job.state).toBe("failed");
    expect(job.retryNotBefore).toBeGreaterThan(Date.now());
    expect(job.attempts).toBe(0);
    const status = await client.getDownloadStatus(added.id!);
    expect(status).toMatchObject({ status: "paused" });
    expect(status?.error).toMatch(/limit for this hoster/);
    delete FILES["https://limited.example/x"];
  });

  it("removing a link job forgets it and deletes the staged files on request", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/a"],
    });
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect((await client.removeDownload(added.id!, true)).success).toBe(true);
    expect(jobs.has(added.id!)).toBe(false);
    await expect(fs.stat(path.join(stagingRoot, added.id!))).rejects.toThrow();
  });
});

describe("per-hoster daily traffic caps", () => {
  const capSettings = (gb: number) => JSON.stringify({ hosterCaps: { "host.example": gb } });

  it("counts fetched bytes against the hoster and lets parts through while under the cap", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader({ settings: capSettings(1) }));
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: Object.keys(FILES),
    });
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect(usage.get("host.example")).toBe(10);
  });

  it("does not hold back or recount a part that is already on disk", async () => {
    mockAllDebrid();
    // The cap is used up, but part 1 was fetched by an earlier attempt.
    usage.set("host.example", 1024 ** 3);
    const client = new AllDebridClient(createDownloader({ settings: capSettings(1) }));
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/a"],
    });
    const dir = path.join(stagingRoot, added.id!);
    const job = await waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null);
    await job.done;
    expect(job.retryNotBefore).toBeGreaterThan(Date.now());
    // Same job again with the part on disk: it completes without touching the tally.
    stagingJobs.clear();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "game.part1.rar"), "AAAA");
    await client.getDownloadStatus(added.id!);
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect(usage.get("host.example")).toBe(1024 ** 3);
  });

  it("books traffic before fetching so concurrent jobs cannot both use the same room", async () => {
    mockAllDebrid();
    // About 8 bytes a day: the 4 and the 6 byte part cannot both fit (the first of a day always does).
    const client = new AllDebridClient(createDownloader({ settings: capSettings(7.45e-9) }));
    const first = await client.addLinks({
      gameId: "g1",
      title: "A",
      links: ["https://host.example/a"],
    });
    const second = await client.addLinks({
      gameId: "g1",
      title: "B",
      links: ["https://host.example/b"],
    });
    const jobs = await Promise.all(
      [first, second].map((added) =>
        waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null).then(async (job) => {
          await job.done;
          return job;
        })
      )
    );
    const paused = jobs.filter((job) => job.retryNotBefore !== undefined);
    expect(paused).toHaveLength(1);
    expect(paused[0]?.error).toMatch(/Daily cap for host\.example (reached|is held)/);
    // Only the part that fit was booked.
    const done = jobs.find((job) => job.retryNotBefore === undefined)!;
    expect(done.state).toBe("running");
    expect([4, 6]).toContain(usage.get("host.example"));
  });

  it("gives booked traffic back when the fetch fails", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader({ settings: capSettings(1) }));
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/boom"],
    });
    const job = await waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null);
    await job.done;
    expect(job.state).toBe("failed");
    expect(usage.get("host.example") ?? 0).toBe(0);
  });

  it("counts the bytes really saved when the size is not known up front", async () => {
    mockAllDebrid();
    const client = new AllDebridClient(createDownloader({ settings: capSettings(1) }));
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/unknown-size"],
    });
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect(usage.get("host.example")).toBe(9);
  });

  it("holds a job back, without failing it, once the hoster's cap is used up", async () => {
    mockAllDebrid();
    // 1 GB cap with 1 GB already used today.
    usage.set("host.example", 1024 ** 3);
    const client = new AllDebridClient(createDownloader({ settings: capSettings(1) }));
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/a"],
    });
    const job = await waitFor(async () => stagingJobs.get(`ad-1:${added.id}`) ?? null);
    await job.done;
    expect(job.error).toMatch(/Daily cap for host\.example reached/);
    const now = new Date();
    expect(job.retryNotBefore).toBe(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    );
    expect(job.attempts).toBe(0);
    expect(await client.getDownloadStatus(added.id!)).toMatchObject({ status: "paused" });
    await expect(fs.stat(path.join(stagingRoot, added.id!, "game.part1.rar"))).rejects.toThrow();
  });
});

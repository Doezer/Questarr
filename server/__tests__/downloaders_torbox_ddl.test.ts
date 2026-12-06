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
vi.mock("../storage.js", () => ({
  storage: {
    getDownloadingGameDownloads: async () =>
      [...jobs.keys()].map((downloadHash) => ({ downloaderId: "tb-1", downloadHash })),
    addDdlJob: async (job: Omit<DdlJob, "createdAt"> & { createdAt?: Date }) => {
      const created = { ...job, password: job.password ?? null, createdAt: new Date() } as DdlJob;
      jobs.set(created.id, created);
      return created;
    },
    getDdlJob: async (id: string) => jobs.get(id),
    getDdlJobsByDownloader: async (downloaderId: string) =>
      [...jobs.values()].filter((j) => j.downloaderId === downloaderId),
    deleteDdlJob: async (id: string) => void jobs.delete(id),
  },
}));

const { TorBoxClient } = await import("../downloaders/torbox.js");
const { STAGING_MARKER, stagingJobs } = await import("../downloaders/debrid-staging.js");
const { isDdlJobId } = await import("../downloaders/realdebrid.js");

const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, error: null, detail: "ok", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let stagingRoot: string;

const createDownloader = (overrides: Partial<Downloader> = {}): Downloader =>
  ({
    id: "tb-1",
    name: "TorBox",
    type: "torbox",
    enabled: true,
    priority: 2,
    password: "secret-key",
    downloadPath: stagingRoot,
    category: "games",
    settings: JSON.stringify({ fetchMode: "local" }),
    ...overrides,
  }) as Downloader;

const FILES: Record<string, { id: number; name: string; body: string }> = {
  "https://host.example/a": { id: 11, name: "game.part1.rar", body: "AAAA" },
  "https://host.example/b": { id: 12, name: "game.part2.rar", body: "BBBBBB" },
};

/** Mock TorBox: createwebdownload -> mylist (finished at once) -> requestdl -> file body. */
function mockTorBox(overrides: Record<string, () => Response> = {}) {
  safeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (overrides[url]) return overrides[url]();
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/webdl/createwebdownload")) {
      const link = String((init?.body as FormData).get("link"));
      const file = FILES[link];
      if (!file) return json400();
      return envelope({ webdownload_id: file.id });
    }
    if (parsed.pathname.endsWith("/torrents/mylist")) return envelope([]);
    if (parsed.pathname.endsWith("/webdl/mylist")) {
      const file = Object.values(FILES).find(
        (f) => String(f.id) === parsed.searchParams.get("id")
      )!;
      return envelope({
        id: file.id,
        name: file.name,
        size: file.body.length,
        download_state: "cached",
        download_finished: true,
        download_present: true,
        files: [{ id: 0, name: file.name, short_name: file.name, size: file.body.length }],
      });
    }
    if (parsed.pathname.endsWith("/webdl/requestdl")) {
      return envelope(`https://dl.example/${parsed.searchParams.get("web_id")}`);
    }
    if (parsed.hostname === "dl.example") {
      const file = Object.values(FILES).find((f) => `/${f.id}` === parsed.pathname);
      return new Response(file?.body ?? "", { status: file ? 200 : 404 });
    }
    if (parsed.pathname.endsWith("/webdl/hosters")) {
      return envelope([
        { name: "Host", domains: ["host.example"], status: true },
        { name: "Down", domains: ["down.example"], status: false },
      ]);
    }
    return new Response("{}", { status: 404 });
  });
}

const json400 = () =>
  new Response(JSON.stringify({ success: false, error: "BAD_LINK", detail: "Unsupported link" }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });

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
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tb-ddl-"));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe("TorBox direct links", () => {
  it("fetches every part through TorBox into staging and reports completion", async () => {
    mockTorBox();
    const client = new TorBoxClient(createDownloader());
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

    const details = await client.getDownloadDetails(added.id!);
    expect(details?.downloadDir).toBe(dir);
    expect((await client.getAllDownloads()).map((d) => d.id)).toContain(added.id);
  });

  it("names the failing part and never publishes completion for a partial copy", async () => {
    mockTorBox();
    const client = new TorBoxClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "Some Game",
      links: ["https://host.example/a", "https://host.example/missing"],
    });
    const job = await waitFor(async () => stagingJobs.get(`tb-1:${added.id}`) ?? null);
    await job.done;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/^Part 2\/2: /);
    await expect(fs.stat(path.join(stagingRoot, added.id!, STAGING_MARKER))).rejects.toThrow();
  });

  it("takes a multi-file web download as a zip of unknown size", async () => {
    FILES["https://host.example/multi"] = { id: 13, name: "pack", body: "ZIPDATA!!" };
    mockTorBox({});
    const base = safeFetchMock.getMockImplementation()!;
    safeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith("/webdl/mylist") && url.includes("id=13")) {
        return envelope({
          id: 13,
          name: "pack",
          size: 3,
          download_state: "cached",
          download_finished: true,
          download_present: true,
          files: [
            { id: 1, name: "a.bin", size: 1 },
            { id: 2, name: "b.bin", size: 2 },
          ],
        });
      }
      return base(url, init);
    });
    const client = new TorBoxClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/multi"],
    });
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    expect(await fs.readFile(path.join(stagingRoot, added.id!, "pack.zip"), "utf8")).toBe(
      "ZIPDATA!!"
    );
    delete FILES["https://host.example/multi"];
  });

  it("checks links against TorBox's hoster list", async () => {
    mockTorBox();
    const checks = await new TorBoxClient(createDownloader()).checkLinks([
      "https://host.example/a",
      "https://files.host.example/z",
      "https://down.example/q",
      "https://nobody.example/q",
    ]);
    expect(checks.map((c) => c.supported)).toEqual([true, true, false, false]);
    expect(checks[3]?.error).toBe("Host not supported by TorBox");
    // The hoster list is fetched once, not per link.
    expect(
      safeFetchMock.mock.calls.filter(([url]) => String(url).includes("/webdl/hosters"))
    ).toHaveLength(1);
  });

  it("refuses links in link-only mode", async () => {
    const result = await new TorBoxClient(
      createDownloader({ settings: null } as Partial<Downloader>)
    ).addLinks({ gameId: "g1", title: "T", links: ["https://host.example/a"] });
    expect(result.success).toBe(false);
  });

  it("removing a link job forgets it and deletes the staged files on request", async () => {
    mockTorBox();
    const client = new TorBoxClient(createDownloader());
    const added = await client.addLinks({
      gameId: "g1",
      title: "T",
      links: ["https://host.example/a"],
    });
    await waitFor(async () => {
      const s = await client.getDownloadStatus(added.id!);
      return s?.status === "completed" ? s : null;
    });
    const removed = await client.removeDownload(added.id!, true);
    expect(removed.success).toBe(true);
    expect(jobs.has(added.id!)).toBe(false);
    await expect(fs.stat(path.join(stagingRoot, added.id!))).rejects.toThrow();
  });
});

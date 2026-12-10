import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = {
  expandLinks: vi.fn(),
  checkLinks: vi.fn(),
  addLinks: vi.fn(),
};

vi.mock("../storage.js", () => ({
  storage: {
    getGame: vi.fn(),
    getDownloader: vi.fn(),
    getEnabledDownloaders: vi.fn(),
    addGameDownload: vi.fn(),
    updateGameStatus: vi.fn(),
    updateGameSearchResultsAvailable: vi.fn(),
    getDdlHosterUsage: vi.fn(),
  },
}));
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../downloaders/realdebrid.js", () => ({
  RealDebridClient: class {
    expandLinks = client.expandLinks;
    checkLinks = client.checkLinks;
    addLinks = client.addLinks;
  },
}));
const tbClient = {
  checkLinks: vi.fn(),
  addLinks: vi.fn(),
};
vi.mock("../downloaders/torbox.js", () => ({
  TorBoxClient: class {
    checkLinks = tbClient.checkLinks;
    addLinks = tbClient.addLinks;
  },
}));
const adClient = {
  checkLinks: vi.fn(),
  addLinks: vi.fn(),
};
vi.mock("../downloaders/alldebrid.js", () => ({
  AllDebridClient: class {
    checkLinks = adClient.checkLinks;
    addLinks = adClient.addLinks;
  },
}));
vi.mock("../logger.js", () => {
  const l = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger: l, routesLogger: l };
});

import { ddlRouter } from "../routes/ddl.js";
import { storage } from "../storage.js";

const RD = { id: "rd-1", type: "realdebrid", enabled: true };

function makeApp(userId = "u1") {
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  app.use((req, _res, next) => {
    req.user = { id: userId } as never;
    next();
  });
  app.use("/api/games/:gameId/ddl", ddlRouter);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(storage.getGame).mockResolvedValue({
    id: "g1",
    title: "Some Game",
    userId: "u1",
  } as never);
  vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
    { id: "qb", type: "qbittorrent" },
    RD,
  ] as never);
  vi.mocked(storage.getDownloader).mockResolvedValue(RD as never);
  client.expandLinks.mockImplementation(async (links: string[]) => links);
});

describe("direct-download routes", () => {
  it("returns 404 for an unknown game and 403 for another user's game", async () => {
    vi.mocked(storage.getGame).mockResolvedValueOnce(undefined);
    await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ links: "https://a.example/x" })
      .expect(404);
    await request(makeApp("other"))
      .post("/api/games/g1/ddl/check")
      .send({ links: "https://a.example/x" })
      .expect(403);
  });

  it("rejects a request with no usable links, a bad body or no Real-Debrid downloader", async () => {
    await request(makeApp())
      .post("/api/games/g1/ddl/links")
      .send({ links: "no links here" })
      .expect(400);
    await request(makeApp()).post("/api/games/g1/ddl/links").send({ links: 12 }).expect(400);
    vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
      { id: "qb", type: "qbittorrent" },
    ] as never);
    await request(makeApp())
      .post("/api/games/g1/ddl/links")
      .send({ links: "https://a.example/x" })
      .expect(400);
    vi.mocked(storage.getDownloader).mockResolvedValue({ id: "qb", type: "qbittorrent" } as never);
    await request(makeApp())
      .post("/api/games/g1/ddl/links")
      .send({ links: "https://a.example/x", downloaderId: "qb" })
      .expect(400);
  });

  it("rejects an empty or oversized container file", async () => {
    await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ containerBase64: "" })
      .expect(400);
    const big = Buffer.alloc(1024 * 1024 + 1).toString("base64");
    await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ containerBase64: big })
      .expect(400);
  });

  it("checks the pasted links and returns their health", async () => {
    client.checkLinks.mockResolvedValue([{ link: "https://a.example/x", supported: true }]);
    const res = await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ links: "see https://a.example/x and https://a.example/x" })
      .expect(200);
    expect(client.expandLinks).toHaveBeenCalledWith(["https://a.example/x"], undefined);
    expect(res.body.links).toEqual([
      {
        link: "https://a.example/x",
        supported: true,
        provider: { id: "rd-1", type: "realdebrid", name: "Real-Debrid" },
      },
    ]);
  });

  it("passes a container file to the client", async () => {
    client.checkLinks.mockResolvedValue([]);
    client.expandLinks.mockResolvedValueOnce(["https://a.example/from-dlc"]);
    await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ containerBase64: Buffer.from("DLC").toString("base64") })
      .expect(200);
    expect(client.expandLinks).toHaveBeenCalledWith([], Buffer.from("DLC"));
  });

  it("sends the links and tracks the download against the game", async () => {
    client.addLinks.mockResolvedValue({ success: true, id: "ddlabc", message: "ok" });
    const res = await request(makeApp())
      .post("/api/games/g1/ddl/links")
      .send({
        links: "https://a.example/x\nhttps://a.example/y",
        archivePassword: "pw",
        title: "Custom",
      })
      .expect(200);
    expect(res.body).toEqual({
      success: true,
      id: "ddlabc",
      links: 2,
      jobs: [{ downloaderId: "rd-1", provider: "Real-Debrid", links: 2, id: "ddlabc" }],
      failures: [],
      failedLinks: [],
    });
    expect(client.addLinks).toHaveBeenCalledWith({
      gameId: "g1",
      title: "Custom",
      links: ["https://a.example/x", "https://a.example/y"],
      password: "pw",
    });
    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        gameId: "g1",
        downloaderId: "rd-1",
        downloadHash: "ddlabc",
        status: "downloading",
      })
    );
    expect(storage.updateGameStatus).toHaveBeenCalledWith(
      "g1",
      { status: "downloading" },
      { preserveCurated: true }
    );
  });

  it("reports a Real-Debrid failure without tracking anything", async () => {
    client.addLinks.mockResolvedValue({ success: false, message: "boom" });
    await request(makeApp())
      .post("/api/games/g1/ddl/links")
      .send({ links: "https://a.example/x" })
      .expect(502);
    expect(storage.addGameDownload).not.toHaveBeenCalled();

    client.expandLinks.mockRejectedValueOnce(new Error("rd down"));
    await request(makeApp())
      .post("/api/games/g1/ddl/check")
      .send({ links: "https://a.example/x" })
      .expect(502);
  });

  describe("with Real-Debrid and TorBox", () => {
    const TB = {
      id: "tb-1",
      type: "torbox",
      enabled: true,
      priority: 2,
      settings: JSON.stringify({ fetchMode: "local" }),
    };
    const A = "https://rapidgator.example/a";
    const B = "https://other.example/b";

    beforeEach(() => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([RD, TB] as never);
      client.checkLinks.mockImplementation(async (links: string[]) =>
        links.map((link) =>
          link === A
            ? { link, supported: true }
            : { link, supported: false, error: "Host not supported by Real-Debrid" }
        )
      );
      tbClient.checkLinks.mockImplementation(async (links: string[]) =>
        links.map((link) => ({ link, supported: link === B, error: "no" }))
      );
    });

    it("assigns each link to the first provider that supports its host", async () => {
      const res = await request(makeApp())
        .post("/api/games/g1/ddl/check")
        .send({ links: `${A}\n${B}\nhttps://nobody.example/c` })
        .expect(200);
      expect(res.body.links.map((l: { provider?: { name: string } }) => l.provider?.name)).toEqual([
        "Real-Debrid",
        "TorBox",
        undefined,
      ]);
      expect(res.body.links[2]).toMatchObject({ supported: false });
      expect(res.body.split).toBe(true);
      // Only what Real-Debrid refused is asked of TorBox.
      expect(tbClient.checkLinks).toHaveBeenCalledWith([B, "https://nobody.example/c"]);
    });

    it("starts one job per provider and tracks each against the game", async () => {
      client.addLinks.mockResolvedValue({ success: true, id: "ddlrd", message: "ok" });
      tbClient.addLinks.mockResolvedValue({ success: true, id: "ddltb", message: "ok" });
      const res = await request(makeApp())
        .post("/api/games/g1/ddl/links")
        .send({ links: `${A}\n${B}` })
        .expect(200);
      expect(res.body.jobs).toEqual([
        { downloaderId: "rd-1", provider: "Real-Debrid", links: 1, id: "ddlrd" },
        { downloaderId: "tb-1", provider: "TorBox", links: 1, id: "ddltb" },
      ]);
      expect(client.addLinks).toHaveBeenCalledWith(expect.objectContaining({ links: [A] }));
      expect(tbClient.addLinks).toHaveBeenCalledWith(expect.objectContaining({ links: [B] }));
      expect(storage.addGameDownload).toHaveBeenCalledTimes(2);
    });

    it("still tracks the jobs that started when another provider fails", async () => {
      client.addLinks.mockResolvedValue({ success: true, id: "ddlrd", message: "ok" });
      tbClient.addLinks.mockResolvedValue({ success: false, message: "quota" });
      const res = await request(makeApp())
        .post("/api/games/g1/ddl/links")
        .send({ links: `${A}\n${B}` })
        .expect(200);
      expect(res.body.failures).toEqual(["TorBox: quota"]);
      expect(res.body.failedLinks).toEqual([B]);
      expect(res.body.jobs).toHaveLength(1);
      expect(storage.addGameDownload).toHaveBeenCalledTimes(1);
      expect(storage.updateGameStatus).toHaveBeenCalled();
    });

    it("reports a 502 naming every provider when none could start", async () => {
      client.addLinks.mockResolvedValue({ success: false, message: "down" });
      tbClient.addLinks.mockResolvedValue({ success: false, message: "quota" });
      const res = await request(makeApp())
        .post("/api/games/g1/ddl/links")
        .send({ links: `${A}\n${B}` })
        .expect(502);
      expect(res.body.error).toBe("Real-Debrid: down; TorBox: quota");
      expect(storage.updateGameStatus).not.toHaveBeenCalled();
    });

    it("skips a TorBox downloader in link-only mode", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        RD,
        { ...TB, settings: null },
      ] as never);
      client.addLinks.mockResolvedValue({ success: true, id: "ddlrd", message: "ok" });
      await request(makeApp())
        .post("/api/games/g1/ddl/links")
        .send({ links: `${A}\n${B}` })
        .expect(200);
      expect(tbClient.addLinks).not.toHaveBeenCalled();
      expect(client.addLinks).toHaveBeenCalledWith(expect.objectContaining({ links: [A, B] }));
    });

    describe("with AllDebrid", () => {
      const AD = { id: "ad-1", type: "alldebrid", enabled: true, priority: 3, settings: null };

      it("gives AllDebrid the links Real-Debrid does not support", async () => {
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([RD, AD] as never);
        adClient.checkLinks.mockImplementation(async (links: string[]) =>
          links.map((link) => ({ link, supported: link === B }))
        );
        adClient.addLinks.mockResolvedValue({ success: true, id: "ddlad", message: "ok" });
        client.addLinks.mockResolvedValue({ success: true, id: "ddlrd", message: "ok" });
        const res = await request(makeApp())
          .post("/api/games/g1/ddl/links")
          .send({ links: `${A}\n${B}` })
          .expect(200);
        expect(res.body.jobs).toEqual([
          { downloaderId: "rd-1", provider: "Real-Debrid", links: 1, id: "ddlrd" },
          { downloaderId: "ad-1", provider: "AllDebrid", links: 1, id: "ddlad" },
        ]);
      });

      it("falls back to the next provider when a hoster's daily cap is used up", async () => {
        const capped = {
          ...RD,
          settings: JSON.stringify({ hosterCaps: { "rapidgator.example": 1 } }),
        };
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([capped, AD] as never);
        vi.mocked(storage.getDdlHosterUsage).mockResolvedValue({
          "rapidgator.example": 1024 ** 3,
        });
        client.checkLinks.mockImplementation(async (links: string[]) =>
          links.map((link) => ({ link, supported: true }))
        );
        adClient.checkLinks.mockImplementation(async (links: string[]) =>
          links.map((link) => ({ link, supported: true }))
        );
        const res = await request(makeApp())
          .post("/api/games/g1/ddl/check")
          .send({ links: `${A}\n${B}` })
          .expect(200);
        // A is out of traffic on Real-Debrid and goes to AllDebrid; B is not capped.
        expect(
          res.body.links.map((l: { provider?: { name: string } }) => l.provider?.name)
        ).toEqual(["AllDebrid", "Real-Debrid"]);
      });

      it("explains a refusal caused by the cap when no other provider takes the link", async () => {
        const capped = {
          ...RD,
          settings: JSON.stringify({ hosterCaps: { "rapidgator.example": 1 } }),
        };
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([capped, AD] as never);
        vi.mocked(storage.getDdlHosterUsage).mockResolvedValue({
          "rapidgator.example": 1024 ** 3,
        });
        client.checkLinks.mockImplementation(async (links: string[]) =>
          links.map((link) => ({ link, supported: true }))
        );
        adClient.checkLinks.mockImplementation(async (links: string[]) =>
          links.map((link) => ({
            link,
            supported: false,
            error: "Host not supported by AllDebrid",
          }))
        );
        const res = await request(makeApp())
          .post("/api/games/g1/ddl/check")
          .send({ links: A })
          .expect(200);
        expect(res.body.links[0]).toMatchObject({ supported: false });
        expect(res.body.links[0].error).toMatch(/Daily cap for rapidgator\.example reached/);
      });
    });

    it("rejects more links than the limit even without Real-Debrid", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([TB] as never);
      const links = Array.from({ length: 501 }, (_, i) => `https://host.example/${i}`).join("\n");
      await request(makeApp()).post("/api/games/g1/ddl/check").send({ links }).expect(400);
    });

    it("refuses a container when only TorBox is configured", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([TB] as never);
      await request(makeApp())
        .post("/api/games/g1/ddl/check")
        .send({ containerBase64: Buffer.from("DLC").toString("base64") })
        .expect(400);
    });
  });
});

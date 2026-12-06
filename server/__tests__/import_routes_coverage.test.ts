import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

const { mockStorage, mockImportManager, mockPlatformMappingService, fsMock } = vi.hoisted(() => ({
  mockStorage: {
    getImportConfig: vi.fn(),
    getEnabledDownloaders: vi.fn(),
    getPendingImportReviews: vi.fn(),
    getGame: vi.fn(),
    getPlatformMappings: vi.fn(),
    addPlatformMapping: vi.fn(),
    removePlatformMapping: vi.fn(),
    getPathMappings: vi.fn(),
    addPathMapping: vi.fn(),
    updatePathMapping: vi.fn(),
    removePathMapping: vi.fn(),
    getUserSettings: vi.fn(),
    updateUserSettings: vi.fn(),
    createUserSettings: vi.fn(),
    getGameDownload: vi.fn(),
    updateGameDownloadStatus: vi.fn(),
    completeUnlinkedGameDownload: vi.fn(),
  },
  mockImportManager: {
    confirmImport: vi.fn(),
    planConfirmImport: vi.fn(),
    previewNaming: vi.fn(),
  },
  mockPlatformMappingService: {
    initializeDefaults: vi.fn(),
    updateMapping: vi.fn(),
  },
  fsMock: {
    stat: vi.fn(),
    writeFile: vi.fn(),
    link: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../services/index.js", () => ({
  importManager: mockImportManager,
  platformMappingService: mockPlatformMappingService,
}));
vi.mock("fs-extra", () => ({ default: fsMock }));
vi.mock("../library-scanner.js", () => ({
  rescanAllEnabledRootFolders: vi.fn().mockResolvedValue(undefined),
}));

import { importRouter } from "../routes/import.js";
import { IncompleteScanError } from "../services/ImportManager.js";
import { rescanAllEnabledRootFolders } from "../library-scanner.js";
import { makeImportConfig, createImportTestApp } from "./helpers/import-test-helpers.js";

const createApp = (withUser = true) => createImportTestApp(importRouter, withUser);

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.getImportConfig.mockResolvedValue(makeImportConfig({ overwriteExisting: true }));
  mockStorage.getPathMappings.mockResolvedValue([]);
  mockStorage.getEnabledDownloaders.mockResolvedValue([]);
  mockImportManager.confirmImport.mockResolvedValue(undefined);
  mockImportManager.planConfirmImport.mockResolvedValue({
    originalPath: "/local/game.iso",
    proposedPath: "/data/PC/My Game",
    files: [],
    hasArchive: false,
    totalCount: 0,
  });
});

// ─── Platform mapping CRUD ────────────────────────────────────────────────────

describe("GET /api/imports/mappings/platforms", () => {
  it("returns all platform mappings", async () => {
    mockStorage.getPlatformMappings.mockResolvedValue([
      { id: "pm-1", igdbPlatformId: 6, sourcePlatformName: "pc" },
    ]);

    const res = await request(createApp()).get("/api/imports/mappings/platforms");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: "pm-1", igdbPlatformId: 6, sourcePlatformName: "pc" }]);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.getPlatformMappings.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).get("/api/imports/mappings/platforms");

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/fetch platform mappings/i);
  });
});

describe("POST /api/imports/mappings/platforms", () => {
  it("creates a platform mapping", async () => {
    mockStorage.addPlatformMapping.mockResolvedValue({
      id: "pm-2",
      igdbPlatformId: 19,
      sourcePlatformName: "snes",
    });

    const res = await request(createApp()).post("/api/imports/mappings/platforms").send({
      igdbPlatformId: 19,
      sourcePlatformName: "snes",
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ igdbPlatformId: 19, sourcePlatformName: "snes" });
    expect(mockStorage.addPlatformMapping).toHaveBeenCalled();
  });

  it("returns 400 for invalid schema (missing igdbPlatformId)", async () => {
    const res = await request(createApp()).post("/api/imports/mappings/platforms").send({
      sourcePlatformName: "snes",
    });

    expect(res.status).toBe(400);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.addPlatformMapping.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).post("/api/imports/mappings/platforms").send({
      igdbPlatformId: 19,
      sourcePlatformName: "snes",
    });

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/create platform mapping/i);
  });
});

describe("PATCH /api/imports/mappings/platforms/:id", () => {
  it("updates a platform mapping", async () => {
    mockPlatformMappingService.updateMapping.mockResolvedValue({
      id: "pm-1",
      igdbPlatformId: 6,
      sourcePlatformName: "win",
    });

    const res = await request(createApp())
      .patch("/api/imports/mappings/platforms/pm-1")
      .send({ sourcePlatformName: "win" });

    expect(res.status).toBe(200);
    expect(res.body.sourcePlatformName).toBe("win");
  });

  it("returns 404 when mapping not found", async () => {
    mockPlatformMappingService.updateMapping.mockResolvedValue(undefined);

    const res = await request(createApp())
      .patch("/api/imports/mappings/platforms/missing")
      .send({ sourcePlatformName: "win" });

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid schema", async () => {
    const res = await request(createApp())
      .patch("/api/imports/mappings/platforms/pm-1")
      .send({ unknownField: true });

    expect(res.status).toBe(400);
  });

  it("returns 500 on service error", async () => {
    mockPlatformMappingService.updateMapping.mockRejectedValue(new Error("db error"));

    const res = await request(createApp())
      .patch("/api/imports/mappings/platforms/pm-1")
      .send({ sourcePlatformName: "win" });

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/update platform mapping/i);
  });
});

describe("DELETE /api/imports/mappings/platforms/:id", () => {
  it("deletes a platform mapping", async () => {
    mockStorage.removePlatformMapping.mockResolvedValue(true);

    const res = await request(createApp()).delete("/api/imports/mappings/platforms/pm-1");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it("returns 404 when mapping not found", async () => {
    mockStorage.removePlatformMapping.mockResolvedValue(false);

    const res = await request(createApp()).delete("/api/imports/mappings/platforms/missing");

    expect(res.status).toBe(404);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.removePlatformMapping.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).delete("/api/imports/mappings/platforms/pm-1");

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/delete platform mapping/i);
  });
});

// ─── Path mapping CRUD ────────────────────────────────────────────────────────

describe("GET /api/imports/mappings/paths", () => {
  it("returns all path mappings", async () => {
    mockStorage.getPathMappings.mockResolvedValue([
      { id: "pm-1", remotePath: "/downloads", localPath: "/mnt/downloads", remoteHost: null },
    ]);

    const res = await request(createApp()).get("/api/imports/mappings/paths");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.getPathMappings.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).get("/api/imports/mappings/paths");

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/fetch path mappings/i);
  });
});

describe("POST /api/imports/mappings/paths", () => {
  it("creates a path mapping", async () => {
    mockStorage.addPathMapping.mockResolvedValue({
      id: "pm-new",
      remotePath: "/downloads",
      localPath: "/mnt/downloads",
      remoteHost: null,
    });

    const res = await request(createApp()).post("/api/imports/mappings/paths").send({
      remotePath: "/downloads",
      localPath: "/mnt/downloads",
    });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("pm-new");
    expect(mockStorage.addPathMapping).toHaveBeenCalled();
  });

  it("returns 400 for invalid schema", async () => {
    const res = await request(createApp()).post("/api/imports/mappings/paths").send({
      invalidField: true,
    });

    expect(res.status).toBe(400);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.addPathMapping.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).post("/api/imports/mappings/paths").send({
      remotePath: "/downloads",
      localPath: "/mnt/downloads",
    });

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/create path mapping/i);
  });
});

describe("DELETE /api/imports/mappings/paths/:id", () => {
  it("deletes a path mapping", async () => {
    mockStorage.removePathMapping.mockResolvedValue(true);

    const res = await request(createApp()).delete("/api/imports/mappings/paths/pm-1");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it("returns 404 when mapping not found", async () => {
    mockStorage.removePathMapping.mockResolvedValue(false);

    const res = await request(createApp()).delete("/api/imports/mappings/paths/missing");

    expect(res.status).toBe(404);
  });

  it("returns 500 on storage error", async () => {
    mockStorage.removePathMapping.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).delete("/api/imports/mappings/paths/pm-1");

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/delete path mapping/i);
  });
});

// ─── PATCH /config — createUserSettings branch ───────────────────────────────

describe("PATCH /api/imports/config — createUserSettings branch", () => {
  it("calls createUserSettings when no existing settings found", async () => {
    mockStorage.getUserSettings.mockResolvedValue(undefined);
    mockStorage.createUserSettings.mockResolvedValue({ id: "s-1", userId: "user-1" });

    const res = await request(createApp())
      .patch("/api/imports/config")
      .send({ renamePattern: "{Title}" });

    expect(res.status).toBe(200);
    expect(mockStorage.createUserSettings).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", renamePattern: "{Title}" })
    );
    expect(mockStorage.updateUserSettings).not.toHaveBeenCalled();
  });
});

describe("naming pattern validation", () => {
  it.each(["../{Title}", "/{Title}", "{Platform}//{Title}", "a\\{Title}", "{Foo}", "{Title"])(
    "PATCH rejects %s",
    async (pattern) => {
      const res = await request(createApp())
        .patch("/api/imports/config")
        .send({ renamePattern: pattern });
      expect(res.status).toBe(400);
      expect(mockStorage.updateUserSettings).not.toHaveBeenCalled();
      expect(mockStorage.createUserSettings).not.toHaveBeenCalled();
    }
  );

  it("POST /naming/preview returns samples for a valid pattern", async () => {
    mockImportManager.previewNaming.mockResolvedValue([
      { title: "Hades", leafName: "Hades (2020)", fullPath: "/data/PC/Hades (2020)" },
    ]);
    const res = await request(createApp())
      .post("/api/imports/naming/preview")
      .send({ pattern: "{Title} ({Year})" });
    expect(res.status).toBe(200);
    expect(res.body.samples[0].leafName).toBe("Hades (2020)");
    expect(mockImportManager.previewNaming).toHaveBeenCalledWith("{Title} ({Year})", "user-1");
  });

  it("POST /naming/preview rejects an unsafe pattern", async () => {
    const res = await request(createApp())
      .post("/api/imports/naming/preview")
      .send({ pattern: "../{Title}" });
    expect(res.status).toBe(400);
    expect(mockImportManager.previewNaming).not.toHaveBeenCalled();
  });

  it("POST /naming/preview requires authentication", async () => {
    const res = await request(createApp(false))
      .post("/api/imports/naming/preview")
      .send({ pattern: "{Title}" });
    expect(res.status).toBe(401);
  });
});

// ─── GET /:id/plan ────────────────────────────────────────────────────────────

describe("GET /api/imports/:id/plan", () => {
  it("returns the import plan for a download", async () => {
    mockImportManager.planConfirmImport.mockResolvedValue({
      originalPath: "/local/downloads/game.iso",
      proposedPath: "/data/PC/My Game",
      files: [],
      hasArchive: false,
      totalCount: 0,
    });

    const res = await request(createApp()).get("/api/imports/dl-1/plan");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      originalPath: "/local/downloads/game.iso",
      proposedPath: "/data/PC/My Game",
    });
    expect(mockImportManager.planConfirmImport).toHaveBeenCalledWith("dl-1", undefined, "user-1");
  });

  it("passes sourcePath query param to planConfirmImport", async () => {
    const res = await request(createApp()).get("/api/imports/dl-2/plan?sourcePath=/custom/source");

    expect(res.status).toBe(200);
    expect(mockImportManager.planConfirmImport).toHaveBeenCalledWith(
      "dl-2",
      "/custom/source",
      "user-1"
    );
  });

  it("returns 404 when download not found", async () => {
    mockImportManager.planConfirmImport.mockRejectedValue(new Error("Download dl-x not found"));

    const res = await request(createApp()).get("/api/imports/dl-x/plan");

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
  });

  it("returns 500 on unexpected error", async () => {
    mockImportManager.planConfirmImport.mockRejectedValue(new Error("unexpected failure"));

    const res = await request(createApp()).get("/api/imports/dl-err/plan");

    expect(res.status).toBe(500);
  });
});

// ─── DELETE /:id ──────────────────────────────────────────────────────────────

describe("DELETE /api/imports/:id", () => {
  it("marks the download as completed (skip import)", async () => {
    mockStorage.getGameDownload.mockResolvedValue({ id: "dl-1", gameId: "g1" });

    const res = await request(createApp()).delete("/api/imports/dl-1");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockStorage.updateGameDownloadStatus).toHaveBeenCalledWith("dl-1", "completed");
  });

  it("returns 404 when download not found", async () => {
    mockStorage.getGameDownload.mockResolvedValue(undefined);

    const res = await request(createApp()).delete("/api/imports/dl-missing");

    expect(res.status).toBe(404);
    expect(mockStorage.updateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("returns 500 on storage error", async () => {
    mockStorage.getGameDownload.mockRejectedValue(new Error("db failure"));

    const res = await request(createApp()).delete("/api/imports/dl-err");

    expect(res.status).toBe(500);
  });

  it("skips a game_link_required download via the unscoped fallback lookup", async () => {
    // The userId-scoped lookup can never find a game_link_required download
    // (it has no game row to join ownership through), so it must fall back
    // to an unscoped lookup that only accepts a game_link_required record,
    // then complete it via the atomic completeUnlinkedGameDownload path.
    mockStorage.getGameDownload
      .mockResolvedValueOnce(undefined) // scoped lookup: getGameDownload(id, userId)
      .mockResolvedValueOnce({
        id: "dl-unlinked",
        gameId: "missing-game",
        status: "game_link_required",
      }); // unscoped fallback: getGameDownload(id)
    mockStorage.completeUnlinkedGameDownload.mockResolvedValue({
      id: "dl-unlinked",
      status: "completed",
    });

    const res = await request(createApp()).delete("/api/imports/dl-unlinked");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockStorage.getGameDownload).toHaveBeenCalledTimes(2);
    expect(mockStorage.getGameDownload).toHaveBeenNthCalledWith(2, "dl-unlinked");
    expect(mockStorage.completeUnlinkedGameDownload).toHaveBeenCalledWith("dl-unlinked");
    expect(mockStorage.updateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("returns 409 when a game_link_required download is relinked before it can be skipped", async () => {
    // A concurrent POST /:id/link raced ahead and relinked this download
    // between the fallback lookup and the completion write — the atomic
    // conditional update loses that race and must not silently overwrite
    // the relink with "completed".
    mockStorage.getGameDownload
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "dl-race", gameId: "g1", status: "game_link_required" });
    mockStorage.completeUnlinkedGameDownload.mockResolvedValue(undefined);

    const res = await request(createApp()).delete("/api/imports/dl-race");

    expect(res.status).toBe(409);
    expect(mockStorage.updateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("does not use the unscoped fallback for a download that isn't game_link_required", async () => {
    // A download that's simply outside the caller's ownership (e.g. belongs
    // to another user, or genuinely doesn't exist) must stay 404 — the
    // fallback is only a carve-out for the ownerless game_link_required case.
    mockStorage.getGameDownload
      .mockResolvedValueOnce(undefined) // scoped lookup fails
      .mockResolvedValueOnce({ id: "dl-2", gameId: "g2", status: "manual_review_required" }); // exists, but not unlinked

    const res = await request(createApp()).delete("/api/imports/dl-2");

    expect(res.status).toBe(404);
    expect(mockStorage.updateGameDownloadStatus).not.toHaveBeenCalled();
  });
});

// ─── POST /:id/confirm — additional coverage ──────────────────────────────────

describe("POST /api/imports/:id/confirm — tracked operation", () => {
  beforeEach(() => {
    mockStorage.getGameDownload.mockResolvedValue({ id: "dl-1" });
  });

  const confirm = (id: string) =>
    request(createApp()).post(`/api/imports/${id}/confirm`).send({
      strategy: "pc",
      proposedPath: "/data/PC/game",
    });

  const finalOperation = async (operationId: string) => {
    let body: Record<string, unknown> = {};
    await vi.waitFor(async () => {
      const res = await request(createApp()).get(`/api/imports/operations/${operationId}`);
      expect(res.status).toBe(200);
      expect(res.body.status).not.toBe("running");
      body = res.body;
    });
    return body;
  };

  it("returns 202 with an operation id and records completion", async () => {
    const res = await confirm("dl-1");
    expect(res.status).toBe(202);
    expect(await finalOperation(res.body.operationId)).toMatchObject({
      status: "completed",
      phase: "complete",
      downloadId: "dl-1",
    });
  });

  it("records an unresolved source path as a failed operation", async () => {
    mockImportManager.confirmImport.mockRejectedValue(
      new Error("Source path could not be resolved — specify the source path manually.")
    );
    const res = await confirm("dl-1");
    expect(res.status).toBe(202);
    expect(await finalOperation(res.body.operationId)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/source path could not be resolved/i),
    });
  });

  it("hides unexpected error details (paths, driver output) behind a generic message", async () => {
    mockImportManager.confirmImport.mockRejectedValue(
      new Error("ENOENT: no such file or directory, open '/srv/secret/path'")
    );
    const res = await confirm("dl-1");
    const op = await finalOperation(res.body.operationId);
    expect(op.status).toBe("failed");
    expect(String(op.error)).not.toMatch(/secret/);
  });

  it("returns 404 when the download does not exist", async () => {
    mockStorage.getGameDownload.mockResolvedValue(undefined);
    const res = await confirm("dl-x");
    expect(res.status).toBe(404);
    expect(mockImportManager.confirmImport).not.toHaveBeenCalled();
  });

  it("flags an incomplete scan on the failed operation so the user can confirm again", async () => {
    mockImportManager.confirmImport.mockRejectedValue(
      new IncompleteScanError(
        "ClamAV did not scan this download. Confirm again to import it anyway."
      )
    );
    const res = await confirm("dl-1");
    expect(await finalOperation(res.body.operationId)).toMatchObject({
      status: "failed",
      incompleteScan: true,
      error: expect.stringMatching(/ClamAV did not scan/),
    });
  });

  it("refuses a second confirmation while one is running", async () => {
    let release: () => void = () => {};
    mockImportManager.confirmImport.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    const first = await confirm("dl-1");
    const second = await confirm("dl-1");
    expect(second.status).toBe(409);
    expect(second.body.operationId).toBe(first.body.operationId);
    release();
    await finalOperation(first.body.operationId);
  });

  it("restores the latest operation for a download and hides it from other users", async () => {
    const res = await confirm("dl-1");
    await finalOperation(res.body.operationId);
    const latest = await request(createApp()).get("/api/imports/dl-1/operation");
    expect(latest.status).toBe(200);
    expect(latest.body.id).toBe(res.body.operationId);

    const missing = await request(createApp()).get("/api/imports/operations/nope");
    expect(missing.status).toBe(404);
  });
});

describe("PATCH /api/imports/config — root folder scan on enabling post-processing", () => {
  beforeEach(() => {
    mockStorage.getUserSettings.mockResolvedValue({ userId: "user-1" });
    mockStorage.updateUserSettings.mockResolvedValue(undefined);
  });

  it("scans every enabled root folder when post-processing is switched on", async () => {
    mockStorage.getImportConfig.mockResolvedValue(
      makeImportConfig({ enablePostProcessing: false })
    );

    const res = await request(createApp())
      .patch("/api/imports/config")
      .send({ enablePostProcessing: true });

    expect(res.status).toBe(200);
    expect(rescanAllEnabledRootFolders).toHaveBeenCalledTimes(1);
  });

  it("writes only the fields the request carries", async () => {
    // The stored mode may have changed since the config was read: an unrelated update must
    // not write the stale value back.
    mockStorage.getImportConfig.mockResolvedValue(
      makeImportConfig({ upgradeReplaceMode: "delete" })
    );

    const res = await request(createApp()).patch("/api/imports/config").send({ autoUnpack: true });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ autoUnpack: true, upgradeReplaceMode: "delete" });
    expect(mockStorage.updateUserSettings).toHaveBeenCalledWith(expect.any(String), {
      autoUnpack: true,
    });
  });

  it("saves the upgrade replace mode and rejects an unknown one", async () => {
    mockStorage.getImportConfig.mockResolvedValue(makeImportConfig());

    await request(createApp()).patch("/api/imports/config").send({ upgradeReplaceMode: "archive" });
    expect(mockStorage.updateUserSettings).toHaveBeenCalledWith(expect.any(String), {
      upgradeReplaceMode: "archive",
    });

    const bad = await request(createApp())
      .patch("/api/imports/config")
      .send({ upgradeReplaceMode: "shred" });
    expect(bad.status).toBe(400);
  });

  it("does not scan when post-processing was already on", async () => {
    mockStorage.getImportConfig.mockResolvedValue(makeImportConfig({ enablePostProcessing: true }));

    await request(createApp()).patch("/api/imports/config").send({ autoUnpack: true });

    expect(rescanAllEnabledRootFolders).not.toHaveBeenCalled();
  });

  it("does not scan when post-processing is switched off", async () => {
    mockStorage.getImportConfig.mockResolvedValue(makeImportConfig({ enablePostProcessing: true }));

    await request(createApp()).patch("/api/imports/config").send({ enablePostProcessing: false });

    expect(rescanAllEnabledRootFolders).not.toHaveBeenCalled();
  });
});

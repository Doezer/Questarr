import { ProwlarrRequestError } from "../prowlarr-errors.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import path from "path";
import {
  mockConfig,
  createStorageMock,
  createIgdbMock,
  createAuthMock,
  createDbMock,
  createDbModuleMock,
  createLoggerMocks,
  createRssMock,
  createTorznabMock,
  createNewznabMock,
  createProwlarrMock,
  createXrelMock,
  createAppriseMock,
  createDownloaderManagerMock,
  createSteamRoutesMock,
  createSearchMock,
  createConfigLoaderMock,
  createSocketMock,
} from "./fixtures/common-route-mocks.js";
import { registerRoutes, parseCategories } from "../routes.js";
import {
  matchUnmatchedFolder,
  ignoreUnmatchedFolder,
  rescanRootFolderById,
  searchUnmatchedFolder,
} from "../library-scanner.js";
import { storage } from "../storage.js";
import { searchAllIndexers } from "../search.js";
import { igdbClient, type IGDBGame } from "../igdb.js";
import {
  type Game,
  type UserSettings,
  type User,
  type Indexer,
  type Downloader,
  type RootFolder,
} from "../../shared/schema.js";
import { DownloaderManager } from "../downloaders.js";
import { torznabClient } from "../torznab.js";
import { newznabClient } from "../newznab.js";
import { rssService } from "../rss.js";
import { prowlarrClient } from "../prowlarr.js";
import { loadProwlarrSyncSettings, saveProwlarrSyncSettings } from "../prowlarr-settings.js";
import { comparePassword } from "../auth.js";
import { routesLogger } from "../logger.js";
import { db } from "../db.js";
import { appriseClient, readAppriseSettings } from "../apprise.js";
import { decryptCredential } from "../credential-crypto.js";
import * as ssrfModule from "../ssrf.js";
import nodeFs from "fs";
import os from "os";
import fsExtra from "fs-extra";
import { normalizeTitle } from "../../shared/title-utils.js";

// Mock dependencies (factory bodies live in ./fixtures/common-route-mocks.ts so they can be
// shared with other test files that also boot the full app via registerRoutes())
vi.mock("../storage.js", () => ({ storage: createStorageMock() }));
vi.mock("../igdb.js", () => ({ igdbClient: createIgdbMock() }));
vi.mock("../auth.js", () => createAuthMock());
vi.mock("../db.js", () => createDbModuleMock());
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../rss.js", () => ({ rssService: createRssMock() }));
vi.mock("../torznab.js", () => ({ torznabClient: createTorznabMock() }));
vi.mock("../newznab.js", () => ({ newznabClient: createNewznabMock() }));
vi.mock("../prowlarr.js", () => ({ prowlarrClient: createProwlarrMock() }));
vi.mock("../prowlarr-settings.js", () => ({
  loadProwlarrSyncSettings: vi.fn().mockResolvedValue(null),
  saveProwlarrSyncSettings: vi.fn().mockResolvedValue(undefined),
  revokeProwlarrHttpOptIn: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../xrel.js", () => createXrelMock());
vi.mock("../apprise.js", async () => createAppriseMock());
vi.mock("../downloaders.js", () => ({ DownloaderManager: createDownloaderManagerMock() }));
vi.mock("../steam-routes.js", () => ({ steamRoutes: createSteamRoutesMock() }));
vi.mock("../search.js", () => createSearchMock());
vi.mock("fs-extra", () => ({
  default: { remove: vi.fn(), pathExists: vi.fn(), readdir: vi.fn() },
}));
// Only the new /api/settings/security-scan/test ClamAV-ping route touches
// node:net anywhere in routes.ts, so mocking it file-wide here is safe.
const netTestState = vi.hoisted(() => ({ nextReply: "PONG\0" as string | null }));
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  class FakeSocket {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    on(event: string, cb: (...args: unknown[]) => void) {
      const arr = this.listeners.get(event) ?? [];
      arr.push(cb);
      this.listeners.set(event, arr);
      return this;
    }
    once(event: string, cb: (...args: unknown[]) => void) {
      return this.on(event, cb);
    }
    emit(event: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(event) ?? []) cb(...args);
    }
    connect(_port: number, _address: string, cb: () => void) {
      queueMicrotask(cb);
      return this;
    }
    write() {
      if (netTestState.nextReply !== null) {
        queueMicrotask(() => {
          this.emit("data", Buffer.from(netTestState.nextReply as string));
          this.emit("close");
        });
      }
      return true;
    }
    setTimeout() {
      return this;
    }
    destroy() {}
  }
  return { ...actual, default: { ...actual, Socket: FakeSocket }, Socket: FakeSocket };
});
// Real isWithinDeletableRootFolder (pure path logic, no fs access) is used by the
// game-delete tests above; only probeRootFolder — which does real fs.stat/statfs —
// needs stubbing so the root-folder create/update route tests below don't depend
// on paths that actually exist on the test runner's filesystem.
vi.mock("../root-folders.js", async () => {
  const actual = await vi.importActual<typeof import("../root-folders.js")>("../root-folders.js");
  return {
    ...actual,
    // The route calls this directly for the library root, which is a fake path in
    // these tests, so it is stubbed here. The real guard is covered on a real
    // filesystem by delete_files_symlink.test.ts. isWithinDeletableRootFolder
    // still uses the real one internally, hence the temp folder further down.
    deletionStaysInRoot: vi.fn().mockResolvedValue(true),
    probeRootFolder: vi.fn().mockResolvedValue({
      accessible: true,
      diskFreeBytes: 1000,
      diskTotalBytes: 2000,
    }),
  };
});
vi.mock("../library-scanner.js", () => ({
  scanRootFolderById: vi.fn().mockResolvedValue(undefined),
  rescanRootFolderById: vi.fn().mockResolvedValue(undefined),
  scanAllEnabledRootFolders: vi.fn().mockResolvedValue(undefined),
  getAllScanProgress: vi.fn().mockReturnValue([]),
  getAllUnmatched: vi.fn().mockReturnValue([]),
  matchUnmatchedFolder: vi.fn(),
  ignoreUnmatchedFolder: vi.fn(),
  searchUnmatchedFolder: vi.fn(),
}));

// Neutralize the IP-keyed rate limiters so cumulative requests across this large
// test file don't trip a shared 30-req/min counter; keep all other exports
// (validators, sanitizers) real. Kept local to this file (not in the shared fixtures)
// since server/__tests__/auth-setup-ratelimit.test.ts deliberately needs the real limiter.
vi.mock("../middleware.js", async () => {
  const actual = await vi.importActual<typeof import("../middleware.js")>("../middleware.js");
  return {
    ...actual,
    sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
    authRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  };
});

vi.mock("../config.js", () => ({ config: mockConfig }));
// The real encryptCredential would load its key through the mocked db module.
vi.mock("../credential-crypto.js", async () => {
  const actual =
    await vi.importActual<typeof import("../credential-crypto.js")>("../credential-crypto.js");
  return {
    ...actual,
    encryptCredential: vi.fn(async (value: string) => `enc:v1:${value}`),
    decryptCredential: vi.fn(async (value: string) => value),
  };
});
vi.mock("../config-loader.js", () => ({ configLoader: createConfigLoaderMock() }));
vi.mock("../socket.js", () => createSocketMock());

function makeRootFolder(overrides: Partial<RootFolder> = {}): RootFolder {
  return {
    id: "rf-1",
    path: "/mnt/old-library",
    name: null,
    enabled: true,
    allowDelete: false,
    accessible: true,
    diskFreeBytes: null,
    diskTotalBytes: null,
    lastScannedAt: null,
    createdAt: new Date("2024-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

// Fixtures shared by the mixed-case Usenet id regression tests (claim, claim-batch, scan)
const USENET_MIXED_CASE_ID = "SABnzbd_nzo_AbCdEf";

function mockSabnzbdClaimTarget() {
  vi.mocked(storage.getGame).mockResolvedValue({
    id: "game-1",
    userId: "user-1",
    status: "wanted",
  } as any);
  vi.mocked(storage.getDownloader).mockResolvedValue({
    id: "dl-1",
    type: "sabnzbd",
  } as any);
}

function mockSabnzbdScanDownload(id: string) {
  vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
    { id: "dl-1", name: "My SABnzbd" } as unknown as Downloader,
  ]);
  vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
    {
      id,
      name: "My.Game.Title",
      status: "downloading",
      downloadType: "usenet",
    } as never,
  ]);
}

describe("API Routes - Extended Coverage", () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    await registerRoutes(app);
  });

  // ─── parseCategories helper ───
  describe("parseCategories", () => {
    it("should return undefined for falsy input", () => {
      expect(parseCategories(null)).toBeUndefined();
      expect(parseCategories(undefined)).toBeUndefined();
      expect(parseCategories("")).toBeUndefined();
    });

    it("should parse comma-separated string", () => {
      expect(parseCategories("1000,2000,3000")).toEqual(["1000", "2000", "3000"]);
    });

    it("should parse array input", () => {
      expect(parseCategories(["1000", "2000"])).toEqual(["1000", "2000"]);
    });

    it("should filter empty strings", () => {
      expect(parseCategories("1000,,2000")).toEqual(["1000", "2000"]);
    });

    it("should return undefined for non-string/non-array input", () => {
      expect(parseCategories(12345)).toBeUndefined();
    });
  });

  // ─── Auth routes ───
  const mockUserHashed = {
    id: "user-1",
    username: "testuser",
    passwordHash: "hashed",
  } as unknown as User;
  const mockUserOldHash = {
    id: "user-1",
    username: "testuser",
    passwordHash: "old-hash",
  } as unknown as User;

  describe("Auth routes", () => {
    describe("GET /api/auth/status", () => {
      it("should return hasUsers true when users exist", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(1);
        const res = await request(app).get("/api/auth/status");
        expect(res.status).toBe(200);
        expect(res.body.hasUsers).toBe(true);
      });

      it("should return hasUsers false when no users", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app).get("/api/auth/status");
        expect(res.status).toBe(200);
        expect(res.body.hasUsers).toBe(false);
      });

      it("should return 500 on error", async () => {
        vi.mocked(storage.countUsers).mockRejectedValue(new Error("DB error"));
        const res = await request(app).get("/api/auth/status");
        expect(res.status).toBe(500);
      });
    });

    describe("POST /api/auth/setup", () => {
      it("should return 403 when users already exist", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(1);
        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "admin", password: "password123" });
        expect(res.status).toBe(403);
      });

      it("should create first user and return token", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        vi.mocked(storage.registerSetupUser).mockResolvedValue({
          id: "user-1",
          username: "admin",
        } as any);

        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "admin", password: "password123" });

        expect(res.status).toBe(200);
        expect(res.body.token).toBe("mock-token");
        expect(res.body.user.username).toBe("admin");
      });

      it("should return 400 for missing username", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app).post("/api/auth/setup").send({ password: "password123" });
        expect(res.status).toBe(400);
      });

      it("should return 400 for short username", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "ab", password: "password123" });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain("at least 3 characters");
      });

      it("should return 400 for short password", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "admin", password: "12345" });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain("at least 8 characters");
      });

      it("should return 400 for too-long username", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "a".repeat(51), password: "password123" });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain("at most 50 characters");
      });

      it("should return 400 for non-string types", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: 123, password: "password123" });
        expect(res.status).toBe(400);
      });

      it("should save IGDB credentials if provided", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        vi.mocked(storage.registerSetupUser).mockResolvedValue({
          id: "user-1",
          username: "admin",
        } as any);

        const igdbClientId = "setupigdbclientid1234567890ab";
        const igdbClientSecret = "setupigdbclientsecret1234567890";
        const res = await request(app).post("/api/auth/setup").send({
          username: "admin",
          password: "password123",
          igdbClientId,
          igdbClientSecret,
        });

        expect(res.status).toBe(200);
        expect(storage.setSystemConfig).toHaveBeenCalledWith("igdb.clientId", igdbClientId);
        expect(storage.setSystemConfig).toHaveBeenCalledWith("igdb.clientSecret", igdbClientSecret);
      });

      it("should reject a partial IGDB credential pair without creating the user", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);

        const res = await request(app).post("/api/auth/setup").send({
          username: "admin",
          password: "password123",
          igdbClientId: "setupigdbclientid1234567890ab",
          // igdbClientSecret omitted
        });

        expect(res.status).toBe(400);
        expect(storage.registerSetupUser).not.toHaveBeenCalled();
      });

      it("should reject a full but malformed IGDB credential pair without creating the user", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);

        const res = await request(app).post("/api/auth/setup").send({
          username: "admin",
          password: "password123",
          igdbClientId: "not-a-real-id",
          igdbClientSecret: "not-a-real-secret",
        });

        expect(res.status).toBe(400);
        expect(storage.registerSetupUser).not.toHaveBeenCalled();
      });

      it("should reject non-string IGDB credential values without creating the user", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);

        const res = await request(app).post("/api/auth/setup").send({
          username: "admin",
          password: "password123",
          igdbClientId: 123456,
          igdbClientSecret: 654321,
        });

        expect(res.status).toBe(400);
        expect(storage.registerSetupUser).not.toHaveBeenCalled();
      });

      it("should handle duplicative setup race condition", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        vi.mocked(storage.registerSetupUser).mockRejectedValue(
          new Error("Setup already completed")
        );

        const res = await request(app)
          .post("/api/auth/setup")
          .send({ username: "admin", password: "password123" });
        expect(res.status).toBe(403);
      });
    });

    describe("POST /api/auth/setup/test-igdb", () => {
      const VALID_CLIENT_ID = "newigdbclientid1234567890ab";
      const VALID_CLIENT_SECRET = "newigdbclientsecret1234567890";

      it("should return 403 once setup is already complete", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(1);
        const res = await request(app)
          .post("/api/auth/setup/test-igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(res.status).toBe(403);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should return 400 when a field is missing", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup/test-igdb")
          .send({ clientId: VALID_CLIENT_ID });
        expect(res.status).toBe(400);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should return 400 when the credential format looks invalid", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        const res = await request(app)
          .post("/api/auth/setup/test-igdb")
          .send({ clientId: "not-a-real-id", clientSecret: "not-a-real-secret" });
        expect(res.status).toBe(400);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should return the test result when setup is still open", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        vi.mocked(igdbClient.testCredentials).mockResolvedValue({
          success: false,
          error: "Invalid Client ID or Client Secret.",
        });
        const res = await request(app)
          .post("/api/auth/setup/test-igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({
          success: false,
          error: "Invalid Client ID or Client Secret.",
        });
      });

      it("should return 500 when testCredentials throws unexpectedly", async () => {
        vi.mocked(storage.countUsers).mockResolvedValue(0);
        vi.mocked(igdbClient.testCredentials).mockRejectedValue(new Error("boom"));
        const res = await request(app)
          .post("/api/auth/setup/test-igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(res.status).toBe(500);
      });
    });

    describe("POST /api/auth/login", () => {
      it("should include steamId64 in the returned user so the client cache keeps the Steam sync button", async () => {
        vi.mocked(storage.getUserByUsername).mockResolvedValue({
          ...mockUserHashed,
          steamId64: "76561198000000000",
        });
        vi.mocked(comparePassword).mockResolvedValue(true);

        const res = await request(app)
          .post("/api/auth/login")
          .send({ username: "testuser", password: "password123" });
        expect(res.status).toBe(200);
        expect(res.body.user).toMatchObject({ steamId64: "76561198000000000" });
      });

      it("should return 401 for invalid credentials", async () => {
        vi.mocked(storage.getUserByUsername).mockResolvedValue(mockUserHashed);
        vi.mocked(comparePassword).mockResolvedValue(false);

        const res = await request(app)
          .post("/api/auth/login")
          .send({ username: "testuser", password: "wrongpassword" });
        expect(res.status).toBe(401);
      });

      it("should log a warning with the trimmed username and IP on failed login", async () => {
        vi.mocked(storage.getUserByUsername).mockResolvedValue(mockUserHashed);
        vi.mocked(comparePassword).mockResolvedValue(false);

        const res = await request(app)
          .post("/api/auth/login")
          .set("X-Forwarded-For", "203.0.113.7")
          .send({ username: "  testuser  ", password: "wrongpassword" });
        expect(res.status).toBe(401);
        expect(routesLogger.warn).toHaveBeenCalledWith(
          { username: "testuser", ip: "203.0.113.7" },
          "Failed login attempt"
        );
      });

      it("should return 400 when username is missing", async () => {
        const res = await request(app).post("/api/auth/login").send({ password: "password123" });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Username and password are required and must be strings");
      });

      it("should return 400 when password is missing", async () => {
        const res = await request(app).post("/api/auth/login").send({ username: "testuser" });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Username and password are required and must be strings");
      });

      it("should return 400 for non-string username", async () => {
        const res = await request(app)
          .post("/api/auth/login")
          .send({ username: 123, password: "password123" });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Username and password are required and must be strings");
      });

      it("should trim username and password before authentication", async () => {
        vi.mocked(storage.getUserByUsername).mockResolvedValue(mockUserHashed);
        vi.mocked(storage.assignOrphanGamesToUser).mockResolvedValue(undefined);
        // Raw password fails (no stored hash with whitespace); trimmed password succeeds.
        vi.mocked(comparePassword)
          .mockResolvedValueOnce(false) // raw "  password123  "
          .mockResolvedValueOnce(true); // trimmed "password123"

        const res = await request(app)
          .post("/api/auth/login")
          .send({ username: "  testuser  ", password: "  password123  " });
        expect(res.status).toBe(200);
        expect(storage.getUserByUsername).toHaveBeenCalledWith("testuser");
        expect(comparePassword).toHaveBeenCalledWith("  password123  ", "hashed");
        expect(comparePassword).toHaveBeenCalledWith("password123", "hashed");
      });
    });

    describe("GET /api/auth/me", () => {
      it("should return current user info", async () => {
        const res = await request(app).get("/api/auth/me");
        expect(res.status).toBe(200);
        expect(res.body.id).toBe("user-1");
        expect(res.body.username).toBe("testuser");
      });
    });

    describe("PATCH /api/auth/password", () => {
      it("should update password successfully", async () => {
        vi.mocked(storage.getUser).mockResolvedValue(mockUserOldHash);
        vi.mocked(comparePassword).mockResolvedValue(true);
        vi.mocked(storage.updateUserPassword).mockResolvedValue(undefined);

        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "oldpass1",
          newPassword: "newpass1",
          confirmPassword: "newpass1",
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      });

      it("should return 404 when user not found", async () => {
        vi.mocked(storage.getUser).mockResolvedValue(null);

        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "oldpass1",
          newPassword: "newpass1",
          confirmPassword: "newpass1",
        });
        expect(res.status).toBe(404);
      });

      it("should return 401 for incorrect current password", async () => {
        vi.mocked(storage.getUser).mockResolvedValue(mockUserOldHash);
        vi.mocked(comparePassword).mockResolvedValue(false);

        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "wrongpass",
          newPassword: "newpass1",
          confirmPassword: "newpass1",
        });
        expect(res.status).toBe(401);
      });

      it("should return 400 for new password too short", async () => {
        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "oldpass1",
          newPassword: "abc",
          confirmPassword: "abc",
        });
        expect(res.status).toBe(400);
      });

      it("should return 400 when passwords do not match", async () => {
        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "oldpass1",
          newPassword: "newpass1",
          confirmPassword: "differentpass",
        });
        expect(res.status).toBe(400);
      });

      it("should trim whitespace from passwords before validation", async () => {
        vi.mocked(storage.getUser).mockResolvedValue(mockUserOldHash);
        vi.mocked(comparePassword).mockResolvedValue(true);
        vi.mocked(storage.updateUserPassword).mockResolvedValue(undefined);

        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "  oldpass1  ",
          newPassword: "  newpass1  ",
          confirmPassword: "  newpass1  ",
        });
        expect(res.status).toBe(200);
        expect(comparePassword).toHaveBeenCalledWith("oldpass1", "old-hash");
      });

      it("should return 500 on unexpected error", async () => {
        vi.mocked(storage.getUser).mockRejectedValue(new Error("DB error"));

        const res = await request(app).patch("/api/auth/password").send({
          currentPassword: "oldpass1",
          newPassword: "newpass1",
          confirmPassword: "newpass1",
        });
        expect(res.status).toBe(500);
      });
    });
  });

  // ─── Health check ───
  describe("GET /api/health", () => {
    it("should return ok", async () => {
      const res = await request(app).get("/api/health");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
    });
  });

  // ─── Unknown API paths ───
  describe("unknown /api paths", () => {
    it("returns a JSON 404 instead of falling through to the SPA", async () => {
      const res = await request(app).get("/api/does-not-exist");
      expect(res.status).toBe(404);
      expect(res.headers["content-type"]).toMatch(/json/);
      expect(res.body).toEqual({ error: "Not found" });
    });

    it("returns a JSON 404 for unknown methods on known paths", async () => {
      const res = await request(app).patch("/api/health");
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found" });
    });
  });

  // ─── Ready check ───
  describe("GET /api/ready", () => {
    it("should return 200 when db and igdb are healthy", async () => {
      vi.mocked(db.get).mockResolvedValue({ result: 1 });
      vi.mocked(igdbClient.getPopularGames).mockResolvedValue([]);

      const res = await request(app).get("/api/ready");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
      expect(res.body.checks).toEqual({ database: "ok", igdb: "ok" });
    });

    it("should return 503 when db check fails", async () => {
      vi.mocked(db.get).mockRejectedValue(new Error("DB connection failed"));
      vi.mocked(igdbClient.getPopularGames).mockResolvedValue([]);

      const res = await request(app).get("/api/ready");
      expect(res.status).toBe(503);
      expect(res.body.status).toBe("error");
      expect(res.body.checks).toEqual({ database: "error", igdb: "ok" });
    });

    it("should return 503 when igdb check fails", async () => {
      vi.mocked(db.get).mockResolvedValue({ result: 1 });
      vi.mocked(igdbClient.getPopularGames).mockRejectedValue(new Error("IGDB error"));

      const res = await request(app).get("/api/ready");
      expect(res.status).toBe(503);
      expect(res.body.status).toBe("error");
      expect(res.body.checks).toEqual({ database: "ok", igdb: "error" });
    });
  });

  // ─── Dashboard status ───
  describe("GET /api/status", () => {
    it("returns dashboard stats for the authenticated user with a no-store cache header", async () => {
      const dashboardStatus = {
        totalGames: 12,
        pendingWishlist: 3,
        activeDownloads: 2,
        recentImports: {
          count: 1,
          items: [
            { gameId: "game-1", title: "Some Game", completedAt: "2026-01-01T00:00:00.000Z" },
          ],
        },
      };
      vi.mocked(storage.getDashboardStatus).mockResolvedValue(dashboardStatus);

      const res = await request(app).get("/api/status");

      expect(res.status).toBe(200);
      expect(res.body).toEqual(dashboardStatus);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(storage.getDashboardStatus).toHaveBeenCalledWith("user-1");
    });

    it("returns 500 when the storage layer throws", async () => {
      vi.mocked(storage.getDashboardStatus).mockRejectedValue(new Error("boom"));

      const res = await request(app).get("/api/status");

      expect(res.status).toBe(500);
      expect(res.body.error).toBeTruthy();
    });
  });

  // ─── Game routes ───
  describe("GET /api/games", () => {
    it("should return user games", async () => {
      const mockGames = [{ id: "game-1", title: "Test Game", userId: "user-1" }];
      vi.mocked(storage.getUserGames).mockResolvedValue(mockGames as unknown as Game[]);

      const response = await request(app).get("/api/games");

      expect(response.status).toBe(200);
      expect(response.body).toEqual(mockGames);
    });

    it("should handle search query", async () => {
      const mockGames = [{ id: "game-1", title: "Test Game", userId: "user-1" }];
      vi.mocked(storage.searchUserGames).mockResolvedValue(mockGames as unknown as Game[]);

      const response = await request(app).get("/api/games?search=Test");
      expect(response.status).toBe(200);
      expect(storage.searchUserGames).toHaveBeenCalledWith("user-1", "Test", false);
    });

    it("should handle status filter", async () => {
      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      const response = await request(app).get("/api/games?status=wanted");
      expect(response.status).toBe(200);
      expect(storage.getUserGames).toHaveBeenCalledWith("user-1", false, ["wanted"]);
    });

    it("should handle includeHidden flag", async () => {
      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      const response = await request(app).get("/api/games?includeHidden=true");
      expect(response.status).toBe(200);
      expect(storage.getUserGames).toHaveBeenCalledWith("user-1", true, undefined);
    });

    it("should return 500 on error", async () => {
      vi.mocked(storage.getUserGames).mockRejectedValue(new Error("DB error"));
      const response = await request(app).get("/api/games");
      expect(response.status).toBe(500);
    });
  });

  describe("GET /api/games/status/:status", () => {
    it("should return games by status", async () => {
      vi.mocked(storage.getUserGamesByStatus).mockResolvedValue([]);
      const response = await request(app).get("/api/games/status/wanted");
      expect(response.status).toBe(200);
    });
  });

  describe("POST /api/games", () => {
    afterEach(() => vi.useRealTimers());
    it("should add a new game", async () => {
      const newGame = { title: "New Game", igdbId: 12345, platform: "PC" };
      const savedGame = { ...newGame, id: "game-new", userId: "user-1" };

      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue(savedGame as unknown as Game);

      const response = await request(app).post("/api/games").send(newGame);
      expect(response.status).toBe(201);
      expect(response.body).toEqual(savedGame);
    });

    it("adds a manual game without an IGDB id as released, and refuses a duplicate title", async () => {
      const manual = { title: "Not On IGDB", source: "manual" };
      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue({ ...manual, id: "m1" } as unknown as Game);

      const created = await request(app).post("/api/games").send(manual);
      expect(created.status).toBe(201);
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Not On IGDB",
          source: "manual",
          releaseStatus: "released",
        })
      );
      expect(vi.mocked(storage.addGame).mock.calls.at(-1)![0].igdbId).toBeUndefined();

      vi.mocked(storage.getUserGames).mockResolvedValue([
        { id: "m1", title: "not on igdb", igdbId: null },
      ] as unknown as Game[]);
      const duplicate = await request(app).post("/api/games").send(manual);
      expect(duplicate.status).toBe(409);
    });

    it("marks an already-released game as released when adding it", async () => {
      const newGame = {
        title: "Previously Released Game",
        igdbId: 12346,
        platform: "PC",
        releaseDate: "2020-01-01",
      };
      const savedGame = {
        ...newGame,
        id: "game-released",
        userId: "user-1",
        releaseStatus: "released",
      };

      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue(savedGame as unknown as Game);

      const response = await request(app).post("/api/games").send(newGame);

      expect(response.status).toBe(201);
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ releaseStatus: "released" })
      );
    });

    it("does not mark a game releasing in the future as released", async () => {
      vi.useFakeTimers({ now: new Date("2026-08-08T12:00:00Z") });
      const futureDate = "2026-08-09";

      const newGame = {
        title: "Future Game",
        igdbId: 12347,
        platform: "PC",
        releaseDate: futureDate,
        releaseStatus: "upcoming",
      };
      const savedGame = {
        ...newGame,
        id: "game-future",
        userId: "user-1",
        releaseStatus: "upcoming",
      };

      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue(savedGame as unknown as Game);

      const response = await request(app).post("/api/games").send(newGame);

      expect(response.status).toBe(201);
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ releaseStatus: "upcoming" })
      );
    });

    it("does not force a release status when releaseDate is omitted", async () => {
      const newGame = {
        title: "Undated Game",
        igdbId: 12348,
        platform: "PC",
        releaseStatus: "upcoming",
      };
      const savedGame = {
        ...newGame,
        id: "game-undated",
        userId: "user-1",
        releaseStatus: "upcoming",
      };

      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue(savedGame as unknown as Game);

      const response = await request(app).post("/api/games").send(newGame);

      expect(response.status).toBe(201);
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ releaseStatus: "upcoming" })
      );
    });

    it("marks a game releasing today as released in any timezone", async () => {
      vi.useFakeTimers({ now: new Date("2026-08-08T12:00:00Z") });
      const today = "2026-08-08";

      const newGame = {
        title: "Releasing Today",
        igdbId: 12349,
        platform: "PC",
        releaseDate: today,
      };
      const savedGame = {
        ...newGame,
        id: "game-today",
        userId: "user-1",
        releaseStatus: "released",
      };

      vi.mocked(storage.getUserGames).mockResolvedValue([]);
      vi.mocked(storage.addGame).mockResolvedValue(savedGame as unknown as Game);

      const response = await request(app).post("/api/games").send(newGame);

      expect(response.status).toBe(201);
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ releaseStatus: "released" })
      );
    });

    it("should prevent duplicate games", async () => {
      const gameData = { title: "Dup Game", igdbId: 100, platform: "PC" };
      const existingGame = { ...gameData, id: "game-100", userId: "user-1" };
      vi.mocked(storage.getUserGames).mockResolvedValue([existingGame as unknown as Game]);

      const response = await request(app).post("/api/games").send(gameData);
      expect(response.status).toBe(409);
    });

    it("should return 400 for a non-numeric steamAppId (fails schema, not sanitizer)", async () => {
      vi.mocked(storage.getUserGames).mockResolvedValue([]);

      const response = await request(app)
        .post("/api/games")
        .send({ title: "New Game", steamAppId: "not-a-number" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid game data");
    });
  });

  describe("PATCH /api/games/:id/status", () => {
    it("should update game status", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      const updatedGame = { id: gameId, status: "completed" };
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.updateGameStatus).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/status`)
        .send({ status: "completed" });
      expect(response.status).toBe(200);
    });

    it("should accept shelved as a valid status", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      const updatedGame = { id: gameId, status: "shelved" };
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.updateGameStatus).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/status`)
        .send({ status: "shelved" });
      expect(response.status).toBe(200);
    });

    it("should return 400 for an invalid status value", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";

      const response = await request(app)
        .patch(`/api/games/${gameId}/status`)
        .send({ status: "dropped" });
      expect(response.status).toBe(400);
    });

    it("should return 404 for non-existent game", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174099";
      vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined);

      const response = await request(app)
        .patch(`/api/games/${gameId}/status`)
        .send({ status: "completed" });
      expect(response.status).toBe(404);
    });
  });

  describe("PATCH /api/games/:id/hidden", () => {
    it("should update hidden status", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      const updatedGame = { id: gameId, hidden: true };
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.updateGameHidden).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/hidden`)
        .send({ hidden: true });
      expect(response.status).toBe(200);
    });

    it("should return 400 for a non-boolean hidden value (fails schema, not sanitizer)", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";

      const response = await request(app)
        .patch(`/api/games/${gameId}/hidden`)
        .send({ hidden: "yes" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid hidden data");
    });
  });

  describe("PATCH /api/games/:id/installed-version", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("should set a trimmed version scoped to the authenticated user", async () => {
      vi.mocked(storage.updateGameInstalledVersion).mockResolvedValue({
        id: gameId,
        installedVersion: "v1.2.3",
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/installed-version`)
        .send({ installedVersion: "  v1.2.3 " });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameInstalledVersion)).toHaveBeenCalledWith(
        gameId,
        "user-1",
        "v1.2.3"
      );
      const { notifyUser } = await import("../socket.js");
      expect(vi.mocked(notifyUser)).toHaveBeenCalledWith("gameUpdated", gameId);
    });

    it("should clear the version with a blank value", async () => {
      vi.mocked(storage.updateGameInstalledVersion).mockResolvedValue({
        id: gameId,
        installedVersion: null,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/installed-version`)
        .send({ installedVersion: "   " });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameInstalledVersion)).toHaveBeenCalledWith(
        gameId,
        "user-1",
        null
      );
    });

    it("should reject a version longer than 64 characters", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/installed-version`)
        .send({ installedVersion: "v".repeat(65) });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid installed version data");
    });

    it("should return 404 when the game is not the user's", async () => {
      vi.mocked(storage.updateGameInstalledVersion).mockResolvedValue(undefined);

      const response = await request(app)
        .patch(`/api/games/${gameId}/installed-version`)
        .send({ installedVersion: "v1" });
      expect(response.status).toBe(404);
    });
  });

  describe("PATCH /api/games/:id/finish-by", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("saves a target day scoped to the authenticated user", async () => {
      vi.mocked(storage.updateGameFinishBy).mockResolvedValue({
        id: gameId,
        finishBy: "2026-12-31",
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/finish-by`)
        .send({ finishBy: "2026-12-31" });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameFinishBy)).toHaveBeenCalledWith(
        gameId,
        "user-1",
        "2026-12-31"
      );
    });

    it("clears the goal with null", async () => {
      vi.mocked(storage.updateGameFinishBy).mockResolvedValue({
        id: gameId,
        finishBy: null,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/finish-by`)
        .send({ finishBy: null });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameFinishBy)).toHaveBeenCalledWith(gameId, "user-1", null);
    });

    it.each(["2026-02-30", "31/12/2026", 12])("rejects %s", async (value) => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/finish-by`)
        .send({ finishBy: value });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid finish-by date");
    });

    it("returns 404 when the game is not the user's", async () => {
      vi.mocked(storage.updateGameFinishBy).mockResolvedValue(undefined);

      const response = await request(app)
        .patch(`/api/games/${gameId}/finish-by`)
        .send({ finishBy: "2026-12-31" });
      expect(response.status).toBe(404);
    });
  });

  describe("PATCH /api/games/:id/upgrade-policy", () => {
    it("also clears an aggregate-only searchResultsAvailable badge when off", async () => {
      const id = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue({
        id,
        upgradePolicy: "off",
        status: "owned",
        searchResultsAvailable: true,
        updateSearchResultsAvailable: false,
        packsSearchResultsAvailable: false,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${id}/upgrade-policy`)
        .send({ upgradePolicy: "off" });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameSearchResultsByCategory)).toHaveBeenCalledWith(id, {
        updates: false,
        packs: false,
      });
      expect(response.body.searchResultsAvailable).toBe(false);
    });

    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("sets the policy scoped to the authenticated user", async () => {
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue({
        id: gameId,
        upgradePolicy: "notify",
        updateSearchResultsAvailable: true,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: "notify" });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameUpgradePolicy)).toHaveBeenCalledWith(
        gameId,
        "user-1",
        "notify"
      );
      expect(vi.mocked(storage.updateGameSearchResultsByCategory)).not.toHaveBeenCalled();
    });

    it("clears the update and pack badges when the game resolves to off", async () => {
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue({
        id: gameId,
        upgradePolicy: "off",
        status: "owned",
        searchResultsAvailable: true,
        updateSearchResultsAvailable: true,
        packsSearchResultsAvailable: false,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: "off" });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameSearchResultsByCategory)).toHaveBeenCalledWith(gameId, {
        updates: false,
        packs: false,
      });
      expect(response.body.updateSearchResultsAvailable).toBe(false);
      expect(response.body.searchResultsAvailable).toBe(false);
    });

    it("clears the badges when the override is removed and the account default is off", async () => {
      vi.mocked(storage.getUserSettings).mockResolvedValueOnce({
        upgradePolicy: "off",
        status: "owned",
      } as never);
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue({
        id: gameId,
        upgradePolicy: null,
        status: "owned",
        updateSearchResultsAvailable: false,
        packsSearchResultsAvailable: true,
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: null });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameSearchResultsByCategory)).toHaveBeenCalledWith(gameId, {
        updates: false,
        packs: false,
      });
    });

    it("leaves the main results badge of a wanted game alone when off", async () => {
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue({
        id: gameId,
        upgradePolicy: "off",
        status: "wanted",
        searchResultsAvailable: true,
        updateSearchResultsAvailable: false,
        packsSearchResultsAvailable: false,
      } as unknown as Game);
      vi.mocked(storage.updateGameSearchResultsByCategory).mockClear();

      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: "off" });
      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGameSearchResultsByCategory)).not.toHaveBeenCalled();
      expect(response.body.searchResultsAvailable).toBe(true);
    });

    it("rejects an unknown policy", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: "always" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid upgrade policy data");
    });

    it("returns 404 when the game is not the user's", async () => {
      vi.mocked(storage.updateGameUpgradePolicy).mockResolvedValue(undefined);

      const response = await request(app)
        .patch(`/api/games/${gameId}/upgrade-policy`)
        .send({ upgradePolicy: "off" });
      expect(response.status).toBe(404);
    });
  });

  describe("GET /api/games/:id", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("returns the user's game", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        title: "Quest",
      } as unknown as Game);
      const response = await request(app).get(`/api/games/${gameId}`);
      expect(response.status).toBe(200);
      expect(response.body.title).toBe("Quest");
    });

    it("returns 404 for an unknown game and 403 for another user's game", async () => {
      vi.mocked(storage.getGame).mockResolvedValueOnce(undefined);
      expect((await request(app).get(`/api/games/${gameId}`)).status).toBe(404);
      vi.mocked(storage.getGame).mockResolvedValueOnce({
        id: gameId,
        userId: "someone-else",
      } as unknown as Game);
      expect((await request(app).get(`/api/games/${gameId}`)).status).toBe(403);
    });

    it("returns 404 for a game hidden by the content filter", async () => {
      vi.mocked(storage.getGame).mockResolvedValueOnce({
        id: gameId,
        userId: "user-1",
        isAdultContent: true,
      } as unknown as Game);
      vi.mocked(storage.getUserSettings).mockResolvedValueOnce({
        hideAdultContent: true,
      } as unknown as Awaited<ReturnType<typeof storage.getUserSettings>>);
      expect((await request(app).get(`/api/games/${gameId}`)).status).toBe(404);
    });

    it("rejects a malformed id", async () => {
      expect((await request(app).get("/api/games/not-a-uuid")).status).toBe(400);
    });
  });

  describe("PATCH /api/games/:id/user-rating", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("should set a valid rating scoped to the authenticated user", async () => {
      const updatedGame = { id: gameId, userRating: 8 };
      vi.mocked(storage.updateGameUserRating).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 8 });
      expect(response.status).toBe(200);
      expect(response.body.userRating).toBe(8);
      expect(vi.mocked(storage.updateGameUserRating)).toHaveBeenCalledWith(gameId, "user-1", 8);
    });

    it("should accept a half-step rating (0.5 increment)", async () => {
      const updatedGame = { id: gameId, userRating: 7.5 };
      vi.mocked(storage.updateGameUserRating).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 7.5 });
      expect(response.status).toBe(200);
    });

    it("should clear the rating with null", async () => {
      const updatedGame = { id: gameId, userRating: null };
      vi.mocked(storage.updateGameUserRating).mockResolvedValue(updatedGame as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: null });
      expect(response.status).toBe(200);
      expect(response.body.userRating).toBeNull();
    });

    it("should return 400 for rating above 10", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 11 });
      expect(response.status).toBe(400);
    });

    it("should return 400 for rating below 0", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: -1 });
      expect(response.status).toBe(400);
    });

    it("should return 400 for rating of 0 (minimum is 0.5)", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 0 });
      expect(response.status).toBe(400);
    });

    it("should return 400 for non-0.5-increment rating", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 7.3 });
      expect(response.status).toBe(400);
    });

    it("should return 404 if game not found (including cross-user access)", async () => {
      vi.mocked(storage.updateGameUserRating).mockResolvedValue(undefined);

      const response = await request(app)
        .patch(`/api/games/${gameId}/user-rating`)
        .send({ userRating: 5 });
      expect(response.status).toBe(404);
    });
  });

  describe("PATCH /api/games/:id/target-platform", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";

    it("updates a complete IGDB target pair", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.updateGame).mockResolvedValue({
        id: gameId,
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 2",
      } as unknown as Game);

      const response = await request(app)
        .patch(`/api/games/${gameId}/target-platform`)
        .send({ targetPlatformId: 8, targetPlatformName: "PlayStation 2" });

      expect(response.status).toBe(200);
      expect(vi.mocked(storage.updateGame)).toHaveBeenCalledWith(gameId, {
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 2",
      });
    });

    it("rejects an incomplete target pair", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/target-platform`)
        .send({ targetPlatformId: 8, targetPlatformName: null });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid target platform data");
    });

    it("rejects a mismatched complete target pair before storage", async () => {
      const response = await request(app)
        .patch(`/api/games/${gameId}/target-platform`)
        .send({ targetPlatformId: 8, targetPlatformName: "PlayStation 5" });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid target platform data");
      expect(vi.mocked(storage.updateGame)).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /api/games/:id", () => {
    it("should remove game", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.removeGame).mockResolvedValue(true);

      const response = await request(app).delete(`/api/games/${gameId}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true, fileDeletion: null });
    });

    it("keeps the game when its media directory cannot be moved aside, so the delete can be retried", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.removeGame).mockClear();
      const rename = vi
        .spyOn(nodeFs.promises, "rename")
        .mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EACCES" }));

      const response = await request(app).delete(`/api/games/${gameId}`);
      rename.mockRestore();
      expect(response.status).toBe(500);
      expect(storage.removeGame).not.toHaveBeenCalled();
    });

    it("keeps the deletion result and flags it when the media folder cannot be discarded afterwards", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.removeGame).mockResolvedValueOnce(true);
      const rename = vi.spyOn(nodeFs.promises, "rename").mockResolvedValue(undefined);
      const rm = vi
        .spyOn(nodeFs.promises, "rm")
        .mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EACCES" }));

      const response = await request(app).delete(`/api/games/${gameId}`);
      rename.mockRestore();
      rm.mockRestore();
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        fileDeletion: null,
        mediaCleanupFailed: true,
      });
    });

    it("puts the media directory back when the database delete fails", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
      } as unknown as Game);
      vi.mocked(storage.removeGame).mockRejectedValueOnce(new Error("db down"));
      const rename = vi.spyOn(nodeFs.promises, "rename").mockResolvedValue(undefined);

      const response = await request(app).delete(`/api/games/${gameId}`);
      const calls = rename.mock.calls.map(([from, to]) => [String(from), String(to)]);
      rename.mockRestore();
      expect(response.status).toBe(500);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.[1]).toContain(".deleting-");
      expect(calls[1]).toEqual([calls[0]?.[1], calls[0]?.[0]]);
    });

    it("should return 404 if game not found", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174099";
      vi.mocked(storage.removeGame).mockResolvedValue(false);

      const response = await request(app).delete(`/api/games/${gameId}`);
      expect(response.status).toBe(404);
    });

    it("should delete library files when deleteFiles=true and path is inside library root", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: "/data/library/MyGame",
      } as unknown as Game);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(storage.removeGame).mockResolvedValue(true);
      vi.mocked(fsExtra.remove).mockResolvedValue(undefined as never);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        fileDeletion: { deleted: true, path: "/data/library/MyGame" },
      });
      expect(fsExtra.remove).toHaveBeenCalledWith(path.resolve("/data/library/MyGame"));
    });

    it("should skip deleting library files when path is outside the library root", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: "/etc/passwd",
      } as unknown as Game);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(storage.removeGame).mockResolvedValue(true);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        fileDeletion: { deleted: false, reason: "outside-library-root", path: "/etc/passwd" },
      });
      expect(fsExtra.remove).not.toHaveBeenCalled();
    });

    it("should never delete the library root itself when a game's libraryPath points at it", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: "/data/library",
      } as unknown as Game);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(storage.getAllRootFolders).mockResolvedValue([]);
      vi.mocked(storage.removeGame).mockResolvedValue(true);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body.fileDeletion).toEqual({
        deleted: false,
        reason: "outside-library-root",
        path: "/data/library",
      });
      expect(fsExtra.remove).not.toHaveBeenCalled();
    });

    it("should delete library files outside the library root when their root folder has allowDelete on", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      const oldLibrary = nodeFs.mkdtempSync(path.join(os.tmpdir(), "old-library-"));
      try {
        vi.mocked(storage.getGame).mockResolvedValue({
          id: gameId,
          userId: "user-1",
          libraryPath: path.join(oldLibrary, "MyGame"),
        } as unknown as Game);
        vi.mocked(storage.getImportConfig).mockResolvedValue({
          libraryRoot: "/data/library",
        } as any);
        vi.mocked(storage.getAllRootFolders).mockResolvedValue([
          makeRootFolder({ path: oldLibrary, allowDelete: true }),
        ]);
        vi.mocked(storage.removeGame).mockResolvedValue(true);
        vi.mocked(fsExtra.remove).mockResolvedValue(undefined as never);

        const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          success: true,
          fileDeletion: { deleted: true, path: path.join(oldLibrary, "MyGame") },
        });
        expect(fsExtra.remove).toHaveBeenCalledWith(path.resolve(path.join(oldLibrary, "MyGame")));
      } finally {
        nodeFs.rmSync(oldLibrary, { recursive: true, force: true });
      }
    });

    it("should still skip deleting library files outside the library root when their root folder has allowDelete off", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: "/mnt/old-library/MyGame",
      } as unknown as Game);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(storage.getAllRootFolders).mockResolvedValue([
        makeRootFolder({ path: "/mnt/old-library", allowDelete: false }),
      ]);
      vi.mocked(storage.removeGame).mockResolvedValue(true);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        fileDeletion: {
          deleted: false,
          reason: "outside-library-root",
          path: "/mnt/old-library/MyGame",
        },
      });
      expect(fsExtra.remove).not.toHaveBeenCalled();
    });

    it("should report deletion failure when fs-extra.remove throws", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: "/data/library/MyGame",
      } as unknown as Game);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(storage.removeGame).mockResolvedValue(true);
      vi.mocked(fsExtra.remove).mockRejectedValue(new Error("EPERM") as never);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        fileDeletion: { deleted: false, reason: "delete-failed", path: "/data/library/MyGame" },
      });
    });

    it("should report deleted:true with null path when no libraryPath was recorded", async () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        userId: "user-1",
        libraryPath: null,
      } as unknown as Game);
      vi.mocked(storage.removeGame).mockResolvedValue(true);

      const response = await request(app).delete(`/api/games/${gameId}?deleteFiles=true`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true, fileDeletion: { deleted: true, path: null } });
      expect(fsExtra.remove).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/games/library-health-check", () => {
    it("should flag a game whose libraryPath no longer exists on disk as drifted", async () => {
      vi.mocked(storage.getUserGames).mockResolvedValue([
        {
          id: "game-1",
          title: "Missing Game",
          libraryPath: "/data/library/PC/Missing Game",
        },
      ] as unknown as Game[]);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(fsExtra.pathExists).mockImplementation(async (p: unknown) => {
        if (p === "/data/library/PC/Missing Game") return false as never;
        return true as never;
      });
      vi.mocked(fsExtra.readdir).mockResolvedValue([] as never);

      const response = await request(app).post("/api/games/library-health-check");

      expect(response.status).toBe(200);
      expect(response.body.drifted).toEqual([
        { id: "game-1", title: "Missing Game", libraryPath: "/data/library/PC/Missing Game" },
      ]);
      expect(response.body.orphaned).toEqual([]);
    });

    it("should flag a folder on disk with no matching game as orphaned", async () => {
      const resolvedRoot = path.resolve("/data/library");
      const platformPath = path.join(resolvedRoot, "PC");
      const knownPath = path.join(platformPath, "Known Game");
      const orphanPath = path.resolve(path.join(platformPath, "Orphan Folder"));

      vi.mocked(storage.getUserGames).mockResolvedValue([
        {
          id: "game-1",
          title: "Known Game",
          libraryPath: knownPath,
        },
      ] as unknown as Game[]);
      vi.mocked(storage.getImportConfig).mockResolvedValue({
        libraryRoot: "/data/library",
      } as any);
      vi.mocked(fsExtra.pathExists).mockResolvedValue(true as never);
      vi.mocked(fsExtra.readdir).mockImplementation(async (dirPath: unknown, opts?: unknown) => {
        if (dirPath === resolvedRoot && (opts as { withFileTypes?: boolean })?.withFileTypes) {
          return [{ name: "PC", isDirectory: () => true }] as never;
        }
        if (dirPath === platformPath) {
          return ["Known Game", "Orphan Folder"].map((name) => ({
            name,
            isDirectory: () => true,
          })) as never;
        }
        return [] as never;
      });

      const response = await request(app).post("/api/games/library-health-check");

      expect(response.status).toBe(200);
      expect(response.body.drifted).toEqual([]);
      expect(response.body.orphaned).toEqual([{ path: orphanPath }]);
    });
  });

  // ─── IGDB routes ───
  describe("IGDB routes", () => {
    describe("GET /api/igdb/search", () => {
      it("should return search results", async () => {
        const mockResults = [{ id: 1, name: "Zelda" }];
        vi.mocked(igdbClient.searchGames).mockResolvedValue(mockResults as unknown as IGDBGame[]);

        const response = await request(app).get("/api/igdb/search?q=Zelda");
        expect(response.status).toBe(200);
        // Adult-content filtering is on by default, so the route over-fetches (2x limit)
        // to still return up to `limit` results after filtering.
        expect(igdbClient.searchGames).toHaveBeenCalledWith("Zelda", 40, {});
      });

      it("should require query parameter", async () => {
        const response = await request(app).get("/api/igdb/search");
        expect(response.status).toBe(400);
      });

      it("should pass includeUndated to IGDB search", async () => {
        vi.mocked(igdbClient.searchGames).mockResolvedValue([]);

        const response = await request(app).get("/api/igdb/search?q=Zelda&includeUndated=true");

        expect(response.status).toBe(200);
        expect(igdbClient.searchGames).toHaveBeenCalledWith("Zelda", 40, {
          includeUndated: true,
          undatedFirst: true,
        });
      });
      it("should pass platform and release year filters to IGDB search", async () => {
        vi.mocked(igdbClient.searchGames).mockResolvedValue([]);

        const response = await request(app).get(
          "/api/igdb/search?q=God%20of%20War&limit=10&platform=8&year=2005"
        );

        expect(response.status).toBe(200);
        expect(igdbClient.searchGames).toHaveBeenCalledWith("God of War", 20, {
          platformId: 8,
          releaseYear: 2005,
        });
      });
    });

    describe("GET /api/igdb/popular", () => {
      it("should return popular games", async () => {
        vi.mocked(igdbClient.getPopularGames).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/popular");
        expect(response.status).toBe(200);
      });
    });

    describe("platform filter on the Discover rows", () => {
      it("passes a known platform on and rejects an unknown one", async () => {
        vi.mocked(igdbClient.getPlatforms).mockResolvedValue([
          { id: 130, name: "Nintendo Switch" },
        ]);
        vi.mocked(igdbClient.getPopularGames).mockResolvedValue([]);
        vi.mocked(igdbClient.getGamesByGenre).mockResolvedValue([]);

        const ok = await request(app).get("/api/igdb/popular?platform=Nintendo%20Switch");
        expect(ok.status).toBe(200);
        expect(igdbClient.getPopularGames).toHaveBeenLastCalledWith(
          expect.any(Number),
          "Nintendo Switch"
        );

        const genre = await request(app).get("/api/igdb/genre/Action?platform=Nintendo%20Switch");
        expect(genre.status).toBe(200);
        expect(igdbClient.getGamesByGenre).toHaveBeenLastCalledWith(
          "Action",
          expect.any(Number),
          0,
          "Nintendo Switch"
        );

        // The By platform route takes its platform from the path and ignores the query value.
        vi.mocked(igdbClient.getGamesByPlatform).mockResolvedValue([]);
        const byPlatform = await request(app).get(
          "/api/igdb/platform/Nintendo%20Switch?platform=Not%20A%20Console"
        );
        expect(byPlatform.status).toBe(200);

        vi.mocked(igdbClient.getPopularGames).mockClear();
        const bad = await request(app).get("/api/igdb/popular?platform=Not%20A%20Console");
        expect(bad.status).toBe(400);
        expect(igdbClient.getPopularGames).not.toHaveBeenCalled();
      });
    });

    describe("GET /api/igdb/recent", () => {
      it("should return recent releases", async () => {
        vi.mocked(igdbClient.getRecentReleases).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/recent");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/igdb/upcoming", () => {
      it("should return upcoming releases", async () => {
        vi.mocked(igdbClient.getUpcomingReleases).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/upcoming");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/igdb/genre/:genre", () => {
      it("should return games by genre", async () => {
        vi.mocked(igdbClient.getGamesByGenre).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/genre/Action");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/igdb/platform/:platform", () => {
      it("should return games by platform", async () => {
        vi.mocked(igdbClient.getGamesByPlatform).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/platform/PC");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/igdb/genres", () => {
      it("should return genres", async () => {
        vi.mocked(igdbClient.getGenres).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/genres");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/igdb/platforms", () => {
      it("should return platforms", async () => {
        vi.mocked(igdbClient.getPlatforms).mockResolvedValue([{ id: 1, name: "Platform 1" }]);
        const response = await request(app).get("/api/igdb/platforms");
        expect(response.status).toBe(200);
        expect(response.headers["cache-control"]).toContain("max-age=86400");
      });

      it("should not let browsers cache an empty platform list", async () => {
        vi.mocked(igdbClient.getPlatforms).mockResolvedValue([]);
        const response = await request(app).get("/api/igdb/platforms");
        expect(response.status).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
      });
    });

    describe("GET /api/igdb/game/:id/franchise", () => {
      it("returns the franchise groups, dropping adult-flagged games", async () => {
        vi.mocked(igdbClient.getGameFranchises).mockResolvedValue([
          {
            name: "Series",
            games: [
              { id: 2, name: "Two" },
              { id: 3, name: "Adult", isAdultContent: true },
            ],
          },
          { name: "Only adult", games: [{ id: 4, name: "Hidden", isAdultContent: true }] },
        ] as unknown as Awaited<ReturnType<typeof igdbClient.getGameFranchises>>);

        const response = await request(app).get("/api/igdb/game/1/franchise");
        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].name).toBe("Series");
        expect(response.body[0].games.map((g: { id: number }) => g.id)).toEqual([2]);
      });

      it("returns 500 when IGDB fails", async () => {
        vi.mocked(igdbClient.getGameFranchises).mockRejectedValue(new Error("boom"));
        const response = await request(app).get("/api/igdb/game/1/franchise");
        expect(response.status).toBe(500);
      });
    });

    describe("GET /api/igdb/game/:id", () => {
      it("should return game details", async () => {
        const mockGame = { id: 1, name: "Zelda" };
        vi.mocked(igdbClient.getGameById).mockResolvedValue(mockGame as unknown as IGDBGame);

        const response = await request(app).get("/api/igdb/game/1");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing game", async () => {
        vi.mocked(igdbClient.getGameById).mockResolvedValue(null as any);
        const response = await request(app).get("/api/igdb/game/9999");
        expect(response.status).toBe(404);
      });
    });
  });

  // ─── Indexer routes ───
  describe("Indexer routes", () => {
    describe("GET /api/indexers", () => {
      it("should return all indexers", async () => {
        vi.mocked(storage.getAllIndexers).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers");
        expect(response.status).toBe(200);
      });

      it("should return 500 on error", async () => {
        vi.mocked(storage.getAllIndexers).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get("/api/indexers");
        expect(response.status).toBe(500);
      });
    });

    describe("POST /api/indexers", () => {
      it("should return 400 when apiKey is missing (fails schema, not sanitizer)", async () => {
        const response = await request(app).post("/api/indexers").send({
          name: "New Indexer",
          url: "https://example.com",
        });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid indexer data");
      });
    });

    describe("GET /api/indexers/enabled", () => {
      it("should return enabled indexers", async () => {
        vi.mocked(storage.getEnabledIndexers).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers/enabled");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/indexers/:id", () => {
      it("should return single indexer", async () => {
        const mockIndexer = { id: "idx-1", name: "Test Indexer" };
        vi.mocked(storage.getIndexer).mockResolvedValue(mockIndexer as unknown as Indexer);

        const response = await request(app).get("/api/indexers/idx-1");
        expect(response.status).toBe(200);
        expect(response.body).toEqual(mockIndexer);
      });

      it("should return 404 for missing indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue(undefined as any);
        const response = await request(app).get("/api/indexers/nonexistent");
        expect(response.status).toBe(404);
      });

      it("should mask the apiKey", async () => {
        const mockIndexer = { id: "idx-1", name: "Test Indexer", apiKey: "fixture-existing-value" };
        vi.mocked(storage.getIndexer).mockResolvedValue(mockIndexer as unknown as Indexer);

        const response = await request(app).get("/api/indexers/idx-1");
        expect(response.status).toBe(200);
        expect(response.body.apiKey).toBe("********");
      });
    });

    describe("PATCH /api/indexers/:id", () => {
      it("should keep the existing apiKey unchanged when the masked sentinel is sent", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "idx-1",
          protocol: "torznab",
          url: "https://indexer.example",
          apiKey: "fixture-existing-value",
        } as unknown as Indexer);
        vi.mocked(storage.updateIndexer).mockResolvedValue({
          id: "idx-1",
          name: "Renamed",
          apiKey: "fixture-existing-value",
        } as unknown as Indexer);

        const response = await request(app)
          .patch("/api/indexers/idx-1")
          .send({ name: "Renamed", apiKey: "********" });

        expect(response.status).toBe(200);
        expect(response.body.apiKey).toBe("********");
        expect(storage.updateIndexer).toHaveBeenCalledWith(
          "idx-1",
          expect.not.objectContaining({ apiKey: expect.anything() })
        );
      });

      it("should update the apiKey when a real value is sent", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "idx-1",
          protocol: "torznab",
          url: "https://indexer.example",
          apiKey: "fixture-existing-value",
        } as unknown as Indexer);
        vi.mocked(storage.updateIndexer).mockResolvedValue({
          id: "idx-1",
          apiKey: "fixture-updated-value",
        } as unknown as Indexer);

        const response = await request(app)
          .patch("/api/indexers/idx-1")
          .send({ apiKey: "fixture-updated-value" });

        expect(response.status).toBe(200);
        expect(storage.updateIndexer).toHaveBeenCalledWith(
          "idx-1",
          expect.objectContaining({ apiKey: "fixture-updated-value" })
        );
      });
    });

    describe("PATCH /api/indexers/:id protocol rules", () => {
      it("refuses to turn an HTTP indexer into a Hydra catalog", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "idx-1",
          protocol: "torznab",
          url: "http://indexer.example/api",
          apiKey: "fixture-key",
        } as unknown as Indexer);
        vi.mocked(storage.updateIndexer).mockClear();

        const response = await request(app)
          .patch("/api/indexers/idx-1")
          .send({ protocol: "hydra" });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe("A Hydra catalog must be served over HTTPS");
        expect(storage.updateIndexer).not.toHaveBeenCalled();
      });

      it("refuses to turn a keyless Hydra catalog into a Torznab indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "idx-1",
          protocol: "hydra",
          url: "https://catalog.example/a.json",
          apiKey: "",
        } as unknown as Indexer);
        vi.mocked(storage.updateIndexer).mockClear();

        const response = await request(app)
          .patch("/api/indexers/idx-1")
          .send({ protocol: "torznab" });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe("API key is required");
        expect(storage.updateIndexer).not.toHaveBeenCalled();
      });
    });

    describe("DELETE /api/indexers/:id", () => {
      it("should delete indexer", async () => {
        vi.mocked(storage.removeIndexer).mockResolvedValue(true);
        const response = await request(app).delete("/api/indexers/idx-1");
        expect(response.status).toBe(204);
      });

      it("should return 404 for missing indexer", async () => {
        vi.mocked(storage.removeIndexer).mockResolvedValue(false);
        const response = await request(app).delete("/api/indexers/nonexistent");
        expect(response.status).toBe(404);
      });
    });

    describe("POST /api/indexers/:id/test", () => {
      it("should test existing indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({ id: "idx-1" } as unknown as Indexer);
        const response = await request(app).post("/api/indexers/idx-1/test");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue(null as any);
        const response = await request(app).post("/api/indexers/nonexistent/test");
        expect(response.status).toBe(404);
      });
    });

    describe("GET /api/indexers/:id/categories", () => {
      it("should return categories", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({ id: "idx-1" } as unknown as Indexer);
        vi.mocked(torznabClient.getCategories).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers/idx-1/categories");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue(null as any);
        const response = await request(app).get("/api/indexers/nonexistent/categories");
        expect(response.status).toBe(404);
      });

      it("should use newznabClient for g4u indexer categories", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "g4u-1",
          protocol: "g4u",
        } as unknown as Indexer);
        vi.mocked(newznabClient.getCategories).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers/g4u-1/categories");
        expect(response.status).toBe(200);
        expect(newznabClient.getCategories).toHaveBeenCalled();
        expect(torznabClient.getCategories).not.toHaveBeenCalled();
      });
    });

    describe("GET /api/indexers/:id/search", () => {
      it("should search specific indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({ id: "idx-1" } as unknown as Indexer);
        const response = await request(app).get("/api/indexers/idx-1/search?query=test");
        expect(response.status).toBe(200);
      });

      it("should require query parameter", async () => {
        const response = await request(app).get("/api/indexers/idx-1/search");
        expect(response.status).toBe(400);
      });

      it("should return 404 for missing indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue(null as any);
        const response = await request(app).get("/api/indexers/nonexistent/search?query=test");
        expect(response.status).toBe(404);
      });

      it("should use newznabClient with dot-separated query for g4u indexer", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "g4u-1",
          protocol: "g4u",
        } as unknown as Indexer);
        vi.mocked(newznabClient.search).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers/g4u-1/search?query=The+Witcher+3");
        expect(response.status).toBe(200);
        expect(newznabClient.search).toHaveBeenCalledWith(
          expect.any(Object),
          expect.objectContaining({ query: "The.Witcher.3" }),
          expect.anything()
        );
        expect(torznabClient.searchGames).not.toHaveBeenCalled();
      });

      it("should use newznabClient for plain newznab indexer search without dot transformation", async () => {
        vi.mocked(storage.getIndexer).mockResolvedValue({
          id: "nzb-1",
          protocol: "newznab",
        } as unknown as Indexer);
        vi.mocked(newznabClient.search).mockResolvedValue([]);
        const response = await request(app).get("/api/indexers/nzb-1/search?query=The+Witcher+3");
        expect(response.status).toBe(200);
        expect(newznabClient.search).toHaveBeenCalledWith(
          expect.any(Object),
          expect.objectContaining({ query: "The Witcher 3" }),
          expect.anything()
        );
      });
    });
  });

  // ─── Downloader routes ───
  describe("Downloader routes", () => {
    describe("POST /api/downloaders", () => {
      it("should create a synology downloader", async () => {
        const createdDownloader = {
          id: "dl-synology",
          name: "Synology",
          type: "synology",
          url: "https://example.com",
          username: "admin",
          password: "secret",
        };
        vi.mocked(storage.addDownloader).mockResolvedValue(
          createdDownloader as unknown as Downloader
        );

        const response = await request(app).post("/api/downloaders").send({
          name: "Synology",
          type: "synology",
          url: "https://example.com",
          username: "admin",
          password: "secret",
          enabled: true,
        });

        expect(response.status).toBe(201);
        expect(storage.addDownloader).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "synology",
            url: "https://example.com",
          })
        );
      });

      it("should return 400 when SABnzbd downloader is missing its API key (fails schema refine)", async () => {
        const response = await request(app).post("/api/downloaders").send({
          name: "SABnzbd",
          type: "sabnzbd",
          url: "https://example.com",
        });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid downloader data");
      });
    });

    describe("PATCH /api/downloaders/:id", () => {
      it("should update a synology downloader", async () => {
        vi.mocked(storage.updateDownloader).mockResolvedValue({
          id: "dl-synology",
          type: "synology",
          url: "https://example.com",
          urlPath: "downloadstation",
        } as unknown as Downloader);

        const response = await request(app).patch("/api/downloaders/dl-synology").send({
          type: "synology",
          url: "https://example.com",
          urlPath: "downloadstation",
        });

        expect(response.status).toBe(200);
        expect(storage.updateDownloader).toHaveBeenCalledWith(
          "dl-synology",
          expect.objectContaining({
            type: "synology",
            urlPath: "downloadstation",
          })
        );
      });
    });

    describe("PATCH /api/downloaders/:id switching TorBox to link-only", () => {
      it("falls back to the saved mode when the staging mode lookup fails", async () => {
        const { stagingJobs } = await import("../downloaders/debrid-staging.js");
        const abort = new AbortController();
        stagingJobs.set("dl-tb:9", {
          state: "running",
          bytesDone: 0,
          bytesTotal: 10,
          startedAt: Date.now(),
          attempts: 1,
          cancelled: false,
          abort,
          done: Promise.resolve(),
        });
        const saved = {
          id: "dl-tb",
          type: "torbox",
          url: "https://api.torbox.app",
          settings: JSON.stringify({ fetchMode: "linkOnly" }),
        } as unknown as Downloader;
        vi.mocked(storage.updateDownloader).mockResolvedValue(saved);
        vi.mocked(storage.getDownloader).mockRejectedValue(new Error("db down"));

        const response = await request(app)
          .patch("/api/downloaders/dl-tb")
          .send({ settings: { fetchMode: "linkOnly" } });

        expect(response.status).toBe(200);
        expect(abort.signal.aborted).toBe(true);
      });

      it("still answers 200 when the staging mode lookup fails", async () => {
        const saved = {
          id: "dl-tb",
          type: "torbox",
          url: "https://api.torbox.app",
          settings: JSON.stringify({ fetchMode: "linkOnly" }),
        } as unknown as Downloader;
        vi.mocked(storage.updateDownloader).mockResolvedValue(saved);
        vi.mocked(storage.getDownloader).mockRejectedValue(new Error("db down"));

        const response = await request(app)
          .patch("/api/downloaders/dl-tb")
          .send({ settings: { fetchMode: "linkOnly" } });

        expect(response.status).toBe(200);
      });

      it("aborts the staging copies still running for that downloader", async () => {
        const { stagingJobs } = await import("../downloaders/debrid-staging.js");
        const abort = new AbortController();
        stagingJobs.set("dl-tb:7", {
          state: "running",
          bytesDone: 0,
          bytesTotal: 10,
          startedAt: Date.now(),
          attempts: 1,
          cancelled: false,
          abort,
          done: Promise.resolve(),
        });
        const linkOnly = {
          id: "dl-tb",
          type: "torbox",
          url: "https://api.torbox.app",
          settings: JSON.stringify({ fetchMode: "linkOnly" }),
        } as unknown as Downloader;
        vi.mocked(storage.updateDownloader).mockResolvedValue(linkOnly);
        vi.mocked(storage.getDownloader).mockResolvedValue(linkOnly);

        const response = await request(app)
          .patch("/api/downloaders/dl-tb")
          .send({ settings: JSON.stringify({ fetchMode: "linkOnly" }) });

        expect(response.status).toBe(200);
        expect(abort.signal.aborted).toBe(true);
        expect(stagingJobs.has("dl-tb:7")).toBe(false);
      });
    });

    describe("GET /api/downloaders", () => {
      it("should return all downloaders", async () => {
        vi.mocked(storage.getAllDownloaders).mockResolvedValue([]);
        const response = await request(app).get("/api/downloaders");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/downloaders/enabled", () => {
      it("should return enabled downloaders", async () => {
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([]);
        const response = await request(app).get("/api/downloaders/enabled");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/downloaders/storage", () => {
      it("should return storage info", async () => {
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
          { id: "dl-1", name: "Test DL" } as unknown as Downloader,
        ]);
        const response = await request(app).get("/api/downloaders/storage");
        expect(response.status).toBe(200);
      });
    });

    describe("GET /api/downloaders/:id", () => {
      it("should return single downloader", async () => {
        const mockDl = { id: "dl-1", name: "Test DL" };
        vi.mocked(storage.getDownloader).mockResolvedValue(mockDl as unknown as Downloader);

        const response = await request(app).get("/api/downloaders/dl-1");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(undefined as any);
        const response = await request(app).get("/api/downloaders/nonexistent");
        expect(response.status).toBe(404);
      });

      it("should mask the password", async () => {
        const mockDl = { id: "dl-1", name: "Test DL", password: "fixture-existing-secret" };
        vi.mocked(storage.getDownloader).mockResolvedValue(mockDl as unknown as Downloader);

        const response = await request(app).get("/api/downloaders/dl-1");
        expect(response.status).toBe(200);
        expect(response.body.password).toBe("********");
      });
    });

    describe("PATCH /api/downloaders/:id", () => {
      it("should keep the existing password unchanged when the masked sentinel is sent", async () => {
        vi.mocked(storage.updateDownloader).mockResolvedValue({
          id: "dl-1",
          name: "Renamed",
          password: "fixture-existing-secret",
        } as unknown as Downloader);

        const response = await request(app)
          .patch("/api/downloaders/dl-1")
          .send({ name: "Renamed", password: "********" });

        expect(response.status).toBe(200);
        expect(response.body.password).toBe("********");
        expect(storage.updateDownloader).toHaveBeenCalledWith(
          "dl-1",
          expect.not.objectContaining({ password: expect.anything() })
        );
      });

      it("should update the password when a real value is sent", async () => {
        vi.mocked(storage.updateDownloader).mockResolvedValue({
          id: "dl-1",
          password: "fixture-updated-secret",
        } as unknown as Downloader);

        const response = await request(app)
          .patch("/api/downloaders/dl-1")
          .send({ password: "fixture-updated-secret" });

        expect(response.status).toBe(200);
        expect(storage.updateDownloader).toHaveBeenCalledWith(
          "dl-1",
          expect.objectContaining({ password: "fixture-updated-secret" })
        );
      });
    });

    describe("DELETE /api/downloaders/:id", () => {
      it("should delete downloader", async () => {
        vi.mocked(storage.removeDownloader).mockResolvedValue(true);
        const response = await request(app).delete("/api/downloaders/dl-1");
        expect(response.status).toBe(204);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.removeDownloader).mockResolvedValue(false);
        const response = await request(app).delete("/api/downloaders/nonexistent");
        expect(response.status).toBe(404);
      });
    });

    describe("POST /api/downloaders/:id/test", () => {
      it("should test existing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        const response = await request(app).post("/api/downloaders/dl-1/test");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
        const response = await request(app).post("/api/downloaders/nonexistent/test");
        expect(response.status).toBe(404);
      });
    });

    describe("GET /api/downloaders/:id/downloads", () => {
      it("should return downloads", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        const response = await request(app).get("/api/downloaders/dl-1/downloads");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
        const response = await request(app).get("/api/downloaders/nonexistent/downloads");
        expect(response.status).toBe(404);
      });
    });

    describe("GET /api/downloaders/:id/downloads/:downloadId", () => {
      it("should return download status", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        vi.mocked(DownloaderManager.getDownloadStatus).mockResolvedValue({ id: "d-1" } as any);

        const response = await request(app).get("/api/downloaders/dl-1/downloads/d-1");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing download", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        vi.mocked(DownloaderManager.getDownloadStatus).mockResolvedValue(null as any);

        const response = await request(app).get("/api/downloaders/dl-1/downloads/d-missing");
        expect(response.status).toBe(404);
      });
    });

    describe("POST /api/downloaders/:id/downloads/:downloadId/pause", () => {
      it("should pause download", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        const response = await request(app).post("/api/downloaders/dl-1/downloads/d-1/pause");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
        const response = await request(app).post(
          "/api/downloaders/nonexistent/downloads/d-1/pause"
        );
        expect(response.status).toBe(404);
      });
    });

    describe("POST /api/downloaders/:id/downloads/:downloadId/resume", () => {
      it("should resume download", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        const response = await request(app).post("/api/downloaders/dl-1/downloads/d-1/resume");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
        const response = await request(app).post(
          "/api/downloaders/nonexistent/downloads/d-1/resume"
        );
        expect(response.status).toBe(404);
      });
    });

    describe("DELETE /api/downloaders/:id/downloads/:downloadId", () => {
      it("should remove download", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue({
          id: "dl-1",
        } as unknown as Downloader);
        const response = await request(app).delete("/api/downloaders/dl-1/downloads/d-1");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing downloader", async () => {
        vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
        const response = await request(app).delete("/api/downloaders/nonexistent/downloads/d-1");
        expect(response.status).toBe(404);
      });
    });
  });

  // ─── Aggregated downloads ───
  describe("GET /api/downloads", () => {
    it("should return aggregated downloads", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([]);
      const response = await request(app).get("/api/downloads");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ downloads: [], errors: [] });
    });

    it("should handle downloader errors gracefully", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "Failing DL" } as unknown as Downloader,
      ]);
      vi.mocked(DownloaderManager.getAllDownloads).mockRejectedValue(
        new Error("Connection failed")
      );

      const response = await request(app).get("/api/downloads");
      expect(response.status).toBe(200);
      expect(response.body.errors).toHaveLength(1);
      expect(response.body.errors[0].downloaderId).toBe("dl-1");
    });

    it("should sanitize downloader error details in production", async () => {
      mockConfig.server.isProduction = true;
      try {
        vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
          { id: "dl-1", name: "Failing DL" } as unknown as Downloader,
        ]);
        vi.mocked(DownloaderManager.getAllDownloads).mockRejectedValue(
          new Error("Sensitive RPC failure")
        );

        const response = await request(app).get("/api/downloads");

        expect(response.status).toBe(200);
        expect(response.body.errors).toHaveLength(1);
        expect(response.body.errors[0]).toMatchObject({
          downloaderId: "dl-1",
          downloaderName: "Failing DL",
          error: "Internal Server Error",
        });
      } finally {
        mockConfig.server.isProduction = false;
      }
    });

    it("should mark downloads as trackedByQuestarr when hash matches with case-insensitive comparison", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My rTorrent", category: "games" } as unknown as Downloader,
      ]);
      // Stored key uses lowercase (as saved by addDownload)
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set(["dl-1:abc123"]));
      // rTorrent returns hashes in UPPERCASE
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "ABC123", name: "Game A", status: "downloading", progress: 50 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      expect(response.body.downloads[0].trackedByQuestarr).toBe(true);
    });

    it("should mark downloads as trackedByQuestarr when hash matches a game download", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My qBit", category: "games" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set(["dl-1:abc123"]));
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "abc123", name: "Game A", status: "downloading", progress: 50 } as never,
        { id: "xyz789", name: "Game B", status: "downloading", progress: 20 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      const downloads = response.body.downloads;
      expect(downloads).toHaveLength(2);
      expect(downloads.find((d: { id: string }) => d.id === "abc123").trackedByQuestarr).toBe(true);
      expect(downloads.find((d: { id: string }) => d.id === "xyz789").trackedByQuestarr).toBe(
        false
      );
    });

    it("should include downloaderCategory from the downloader settings", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My qBit", category: "games" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "abc123", name: "Game A", status: "downloading", progress: 50 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      expect(response.body.downloads[0].downloaderCategory).toBe("games");
    });

    it("should omit downloaderCategory when the downloader has no category configured", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My DL" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "abc123", name: "Game A", status: "downloading", progress: 50 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      expect(response.body.downloads[0].downloaderCategory).toBeUndefined();
    });

    it("should include gameStatus for tracked downloads", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My qBit" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set(["dl-1:abc123"]));
      vi.mocked(storage.getTrackedDownloadGameStatuses).mockResolvedValue(
        new Map([["dl-1:abc123", "owned"]])
      );
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "abc123", name: "Game A", status: "seeding", progress: 100 } as never,
        { id: "xyz789", name: "Game B", status: "downloading", progress: 50 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      const downloads = response.body.downloads;
      expect(downloads.find((d: { id: string }) => d.id === "abc123").gameStatus).toBe("owned");
      expect(downloads.find((d: { id: string }) => d.id === "xyz789").gameStatus).toBeUndefined();
    });

    it("should resolve gameStatus via case-insensitive hash fallback", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My rTorrent" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set(["dl-1:abc123"]));
      vi.mocked(storage.getTrackedDownloadGameStatuses).mockResolvedValue(
        new Map([["dl-1:abc123", "owned"]])
      );
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "ABC123", name: "Game A", status: "seeding", progress: 100 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      expect(response.body.downloads[0].gameStatus).toBe("owned");
    });

    it("should return downloads without gameStatus when getTrackedDownloadGameStatuses fails", async () => {
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My qBit" } as unknown as Downloader,
      ]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      vi.mocked(storage.getTrackedDownloadGameStatuses).mockRejectedValue(new Error("DB error"));
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        { id: "abc123", name: "Game A", status: "downloading", progress: 50 } as never,
      ]);

      const response = await request(app).get("/api/downloads");

      expect(response.status).toBe(200);
      expect(response.body.downloads[0].gameStatus).toBeUndefined();
    });
  });

  // ─── Scan for unlinked downloads ───
  describe("GET /api/downloads/scan", () => {
    it("returns a mixed-case Usenet id verbatim instead of lowercasing it", async () => {
      mockSabnzbdScanDownload(USENET_MIXED_CASE_ID);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());

      const response = await request(app).get("/api/downloads/scan");

      expect(response.status).toBe(200);
      const download = response.body.groups[0].downloads[0];
      expect(download.downloadId).toBe(USENET_MIXED_CASE_ID);
      expect(download.downloadHash).toBe(USENET_MIXED_CASE_ID);
    });

    it("excludes a mixed-case Usenet id from the scan when it is already tracked with that exact casing", async () => {
      mockSabnzbdScanDownload(USENET_MIXED_CASE_ID);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(
        new Set([`dl-1:${USENET_MIXED_CASE_ID}`])
      );

      const response = await request(app).get("/api/downloads/scan");

      expect(response.status).toBe(200);
      expect(response.body.groups).toHaveLength(0);
    });

    it("still normalizes torrent hash casing for the tracked-key comparison", async () => {
      const hashLower = "a".repeat(40);
      const hashUpper = "A".repeat(40);
      vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
        { id: "dl-1", name: "My rTorrent" } as unknown as Downloader,
      ]);
      // Stored key uses lowercase; live client returns uppercase
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set([`dl-1:${hashLower}`]));
      vi.mocked(DownloaderManager.getAllDownloads).mockResolvedValue([
        {
          id: hashUpper,
          name: "My.Game.Title",
          status: "downloading",
          downloadType: "torrent",
        } as never,
      ]);

      const response = await request(app).get("/api/downloads/scan");

      expect(response.status).toBe(200);
      expect(response.body.groups).toHaveLength(0);
    });
  });

  // ─── Notification routes ───
  describe("Notification routes", () => {
    describe("GET /api/notifications", () => {
      it("should return notifications", async () => {
        vi.mocked(storage.getNotifications).mockResolvedValue([]);
        const response = await request(app).get("/api/notifications");
        expect(response.status).toBe(200);
      });

      it("should return 500 on error", async () => {
        vi.mocked(storage.getNotifications).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get("/api/notifications");
        expect(response.status).toBe(500);
      });
    });

    describe("POST /api/notifications", () => {
      it("should return 400 when required fields are missing", async () => {
        const response = await request(app).post("/api/notifications").send({});
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid notification data");
      });
    });

    describe("GET /api/notifications/unread-count", () => {
      it("should return unread count", async () => {
        vi.mocked(storage.getUnreadNotificationsCount).mockResolvedValue(5);
        const response = await request(app).get("/api/notifications/unread-count");
        expect(response.status).toBe(200);
        expect(response.body.count).toBe(5);
      });
    });

    describe("PUT /api/notifications/:id/read", () => {
      it("should mark notification as read", async () => {
        vi.mocked(storage.markNotificationAsRead).mockResolvedValue({
          id: "n-1",
          read: true,
        } as any);
        const response = await request(app).put("/api/notifications/n-1/read");
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing notification", async () => {
        vi.mocked(storage.markNotificationAsRead).mockResolvedValue(null as any);
        const response = await request(app).put("/api/notifications/nonexistent/read");
        expect(response.status).toBe(404);
      });
    });

    describe("PUT /api/notifications/read-all", () => {
      it("should mark all as read", async () => {
        const response = await request(app).put("/api/notifications/read-all");
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
      });
    });

    describe("DELETE /api/notifications", () => {
      it("should clear all notifications", async () => {
        const response = await request(app).delete("/api/notifications");
        expect(response.status).toBe(204);
      });
    });
  });

  // ─── Config routes ───
  describe("GET /api/config", () => {
    it("should return config with DB credentials", async () => {
      vi.mocked(storage.getSystemConfig)
        .mockResolvedValueOnce("db-client-id")
        .mockResolvedValueOnce("db-secret")
        .mockResolvedValueOnce(null as any); // xrel_api_base

      const response = await request(app).get("/api/config");
      expect(response.status).toBe(200);
      expect(response.body.igdb.configured).toBe(true);
      expect(response.body.igdb.source).toBe("database");
    });

    it("should fallback to env credentials", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(null as any);

      const response = await request(app).get("/api/config");
      expect(response.status).toBe(200);
      expect(response.body.igdb.configured).toBe(true);
      expect(response.body.igdb.source).toBe("env");
    });
  });

  // ─── IGDB settings ───
  describe("IGDB settings", () => {
    describe("GET /api/settings/igdb", () => {
      it("should return IGDB settings from DB", async () => {
        vi.mocked(storage.getSystemConfig)
          .mockResolvedValueOnce("db-client-id")
          .mockResolvedValueOnce("db-secret");

        const response = await request(app).get("/api/settings/igdb");
        expect(response.status).toBe(200);
        expect(response.body.configured).toBe(true);
        expect(response.body.source).toBe("database");
      });
    });

    describe("POST /api/settings/igdb", () => {
      // Twitch Client IDs/Secrets are 20-40 char alphanumeric tokens; the endpoint now rejects
      // anything shorter/punctuated before it ever touches storage, so fixtures must look real.
      const VALID_CLIENT_ID = "newigdbclientid1234567890ab";
      const VALID_CLIENT_SECRET = "newigdbclientsecret1234567890";

      it("should update IGDB credentials", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue("existing-secret");
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
      });

      it("should return 400 when clientId is missing", async () => {
        const response = await request(app).post("/api/settings/igdb").send({});
        expect(response.status).toBe(400);
      });

      it("should return 400 when the credential format looks invalid", async () => {
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: "not-a-real-id", clientSecret: "not-a-real-secret" });
        expect(response.status).toBe(400);
      });

      it("should return 400 (not 500) when clientId is a non-string value", async () => {
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: 123456, clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(400);
      });

      it("should return 400 (not 500) when clientSecret is a non-string value", async () => {
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: 123456 });
        expect(response.status).toBe(400);
      });

      it("should require the secret for a clientId-only update when no DB secret exists yet (env-only configured)", async () => {
        // appConfig.igdb.isConfigured is true in this test's mock, simulating an env-configured
        // instance; storage.getSystemConfig defaults to undefined, i.e. no DB secret yet. A
        // clientId-only update here must not silently save a DB clientId with no DB secret to
        // pair it with (getCredentials() only uses DB creds when both are present together).
        vi.mocked(storage.getSystemConfig).mockResolvedValue(undefined);
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: VALID_CLIENT_ID });
        expect(response.status).toBe(400);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should handle masked secret update", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue("existing-secret");
        const response = await request(app)
          .post("/api/settings/igdb")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: "********" });
        expect(response.status).toBe(200);
        // Should NOT save the masked value
        expect(storage.setSystemConfig).toHaveBeenCalledWith("igdb.clientId", VALID_CLIENT_ID);
        expect(storage.setSystemConfig).not.toHaveBeenCalledWith("igdb.clientSecret", "********");
      });
    });

    describe("POST /api/settings/igdb/test", () => {
      const VALID_CLIENT_ID = "newigdbclientid1234567890ab";
      const VALID_CLIENT_SECRET = "newigdbclientsecret1234567890";

      it("should return success when the credentials are valid", async () => {
        vi.mocked(igdbClient.testCredentials).mockResolvedValue({ success: true });
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true });
        expect(igdbClient.testCredentials).toHaveBeenCalledWith(
          VALID_CLIENT_ID,
          VALID_CLIENT_SECRET
        );
      });

      it("should return 400 with the server's error when credentials are rejected", async () => {
        vi.mocked(igdbClient.testCredentials).mockResolvedValue({
          success: false,
          error: "Invalid Client ID or Client Secret.",
        });
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid Client ID or Client Secret.");
      });

      it("should return 400 when clientId is missing", async () => {
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(400);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should return 400 when the credential format looks invalid", async () => {
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: "not-a-real-id", clientSecret: "not-a-real-secret" });
        expect(response.status).toBe(400);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should test against the stored secret when clientSecret is the masked placeholder", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue(VALID_CLIENT_SECRET);
        vi.mocked(igdbClient.testCredentials).mockResolvedValue({ success: true });
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: "********" });
        expect(response.status).toBe(200);
        expect(igdbClient.testCredentials).toHaveBeenCalledWith(
          VALID_CLIENT_ID,
          VALID_CLIENT_SECRET
        );
      });

      it("should return 400 when the placeholder is sent but no secret is stored", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue(undefined);
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: "********" });
        expect(response.status).toBe(400);
        expect(igdbClient.testCredentials).not.toHaveBeenCalled();
      });

      it("should return 500 when testCredentials throws unexpectedly", async () => {
        vi.mocked(igdbClient.testCredentials).mockRejectedValue(new Error("boom"));
        const response = await request(app)
          .post("/api/settings/igdb/test")
          .send({ clientId: VALID_CLIENT_ID, clientSecret: VALID_CLIENT_SECRET });
        expect(response.status).toBe(500);
      });
    });
  });

  // ─── User Settings ───
  describe("User settings", () => {
    describe("GET /api/settings", () => {
      it("should return user settings", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue({ id: "s-1" } as any);
        const response = await request(app).get("/api/settings");
        expect(response.status).toBe(200);
      });

      it("should create default settings if they don't exist", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue(null as any);
        vi.mocked(storage.createUserSettings).mockResolvedValue({ id: "s-new" } as any);

        const response = await request(app).get("/api/settings");
        expect(response.status).toBe(200);
        expect(storage.createUserSettings).toHaveBeenCalled();
      });
    });

    describe("PATCH /api/settings", () => {
      it("should update user settings", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue({ id: "s-1" } as any);
        vi.mocked(storage.updateUserSettings).mockResolvedValue({ id: "s-1" } as any);

        const response = await request(app).patch("/api/settings").send({});
        expect(response.status).toBe(200);
      });

      it("clears update badges of games following an account default of off", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue({ id: "s-1" } as UserSettings);
        vi.mocked(storage.updateUserSettings).mockResolvedValue({
          id: "s-1",
          upgradePolicy: "off",
        } as UserSettings);
        vi.mocked(storage.getUserGames).mockResolvedValueOnce([
          {
            id: "g-follow",
            status: "owned",
            upgradePolicy: null,
            updateSearchResultsAvailable: true,
          },
          {
            id: "g-notify",
            status: "owned",
            upgradePolicy: "notify",
            updateSearchResultsAvailable: true,
          },
          {
            id: "g-clean",
            status: "owned",
            upgradePolicy: null,
            updateSearchResultsAvailable: false,
          },
        ] as unknown as Game[]);
        vi.mocked(storage.updateGameSearchResultsByCategory).mockClear();

        const response = await request(app).patch("/api/settings").send({ upgradePolicy: "off" });
        expect(response.status).toBe(200);
        expect(vi.mocked(storage.updateGameSearchResultsByCategory)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(storage.updateGameSearchResultsByCategory)).toHaveBeenCalledWith(
          "g-follow",
          { updates: false, packs: false }
        );
      });

      it("should return 400 for an invalid transferMode", async () => {
        const response = await request(app)
          .patch("/api/settings")
          .send({ transferMode: "not-a-real-mode" });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid settings data");
      });

      it("should accept igdbRateLimitPerSecond at boundary value 1", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue({ id: "s-1" } as any);
        vi.mocked(storage.updateUserSettings).mockResolvedValue({ id: "s-1" } as any);

        const response = await request(app)
          .patch("/api/settings")
          .send({ igdbRateLimitPerSecond: 1 });
        expect(response.status).toBe(200);
      });

      it("should accept igdbRateLimitPerSecond at boundary value 4", async () => {
        vi.mocked(storage.getUserSettings).mockResolvedValue({ id: "s-1" } as any);
        vi.mocked(storage.updateUserSettings).mockResolvedValue({ id: "s-1" } as any);

        const response = await request(app)
          .patch("/api/settings")
          .send({ igdbRateLimitPerSecond: 4 });
        expect(response.status).toBe(200);
      });

      it("should reject igdbRateLimitPerSecond below 1", async () => {
        const response = await request(app)
          .patch("/api/settings")
          .send({ igdbRateLimitPerSecond: 0 });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid settings data");
      });

      it("should reject igdbRateLimitPerSecond above 4", async () => {
        const response = await request(app)
          .patch("/api/settings")
          .send({ igdbRateLimitPerSecond: 5 });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe("Invalid settings data");
      });
    });
  });

  // ─── RSS routes ───
  describe("RSS routes", () => {
    describe("GET /api/rss/feeds", () => {
      it("should return RSS feeds", async () => {
        vi.mocked(storage.getAllRssFeeds).mockResolvedValue([]);
        const response = await request(app).get("/api/rss/feeds");
        expect(response.status).toBe(200);
      });

      it("should return 500 on error", async () => {
        vi.mocked(storage.getAllRssFeeds).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get("/api/rss/feeds");
        expect(response.status).toBe(500);
      });
    });

    describe("PUT /api/rss/feeds/:id", () => {
      it("should update RSS feed", async () => {
        vi.mocked(storage.updateRssFeed).mockResolvedValue({ id: "feed-1" } as any);
        const response = await request(app)
          .put("/api/rss/feeds/feed-1")
          .send({ name: "Updated feed" });
        expect(response.status).toBe(200);
      });

      it("should return 404 for missing feed", async () => {
        vi.mocked(storage.updateRssFeed).mockResolvedValue(null as any);
        const response = await request(app)
          .put("/api/rss/feeds/nonexistent")
          .send({ name: "Updated" });
        expect(response.status).toBe(404);
      });
    });

    describe("DELETE /api/rss/feeds/:id", () => {
      it("should delete RSS feed", async () => {
        vi.mocked(storage.removeRssFeed).mockResolvedValue(true);
        const response = await request(app).delete("/api/rss/feeds/feed-1");
        expect(response.status).toBe(204);
      });

      it("should return 404 for missing feed", async () => {
        vi.mocked(storage.removeRssFeed).mockResolvedValue(false);
        const response = await request(app).delete("/api/rss/feeds/nonexistent");
        expect(response.status).toBe(404);
      });
    });

    describe("GET /api/rss/items", () => {
      it("should return RSS items", async () => {
        vi.mocked(storage.getAllRssFeedItems).mockResolvedValue([]);
        const response = await request(app).get("/api/rss/items");
        expect(response.status).toBe(200);
      });
    });

    describe("POST /api/rss/refresh", () => {
      it("should refresh all feeds", async () => {
        const response = await request(app).post("/api/rss/refresh");
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
      });

      it("should return 500 on error", async () => {
        vi.mocked(rssService.refreshFeeds).mockRejectedValue(new Error("RSS error"));
        const response = await request(app).post("/api/rss/refresh");
        expect(response.status).toBe(500);
      });
    });
  });

  // ─── Indexer test route ───
  describe("POST /api/indexers/test", () => {
    it("should return 400 for missing url/apiKey", async () => {
      const response = await request(app).post("/api/indexers/test").send({});
      expect(response.status).toBe(400);
    });

    it("should use torznabClient when protocol is torznab", async () => {
      vi.mocked(torznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      const response = await request(app)
        .post("/api/indexers/test")
        .send({ url: "https://example.com", apiKey: "key", protocol: "torznab" });
      expect(response.status).toBe(200);
      expect(torznabClient.testConnection).toHaveBeenCalled();
      expect(newznabClient.testConnection).not.toHaveBeenCalled();
    });

    it("should use newznabClient when protocol is g4u", async () => {
      vi.mocked(newznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      const response = await request(app)
        .post("/api/indexers/test")
        .send({ url: "https://api.g4u.to/api", apiKey: "key", protocol: "g4u" });
      expect(response.status).toBe(200);
      expect(newznabClient.testConnection).toHaveBeenCalled();
      expect(torznabClient.testConnection).not.toHaveBeenCalled();
    });

    it("should use newznabClient when protocol is newznab", async () => {
      vi.mocked(newznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      const response = await request(app)
        .post("/api/indexers/test")
        .send({ url: "https://nzb.example.com/api", apiKey: "key", protocol: "newznab" });
      expect(response.status).toBe(200);
      expect(newznabClient.testConnection).toHaveBeenCalled();
      expect(torznabClient.testConnection).not.toHaveBeenCalled();
    });

    // Regression: the route used to hard-code allowInsecureLan=false, so testing
    // a plain-HTTP LAN indexer withheld the key and always failed with 401.
    it("passes the insecure LAN opt-in through to the connection test", async () => {
      vi.mocked(torznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      await request(app)
        .post("/api/indexers/test")
        .send({ url: "http://192.168.1.10:9696/1/api", apiKey: "key", allowInsecureLan: true });
      expect(torznabClient.testConnection).toHaveBeenCalledWith(
        expect.objectContaining({ allowInsecureLan: true })
      );
    });

    it("keeps insecure LAN off unless the payload opts in", async () => {
      vi.mocked(torznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      await request(app)
        .post("/api/indexers/test")
        .send({ url: "http://192.168.1.10:9696/1/api", apiKey: "key", allowInsecureLan: "yes" });
      expect(torznabClient.testConnection).toHaveBeenCalledWith(
        expect.objectContaining({ allowInsecureLan: false })
      );
    });

    it("should default to torznabClient when no protocol is given", async () => {
      vi.mocked(torznabClient.testConnection).mockResolvedValue({ success: true, message: "ok" });
      const response = await request(app)
        .post("/api/indexers/test")
        .send({ url: "https://example.com", apiKey: "key" });
      expect(response.status).toBe(200);
      expect(torznabClient.testConnection).toHaveBeenCalled();
      expect(newznabClient.testConnection).not.toHaveBeenCalled();
    });
  });

  // ─── Downloader test route ───
  describe("POST /api/downloaders/test", () => {
    it("should return 400 for missing type/url", async () => {
      const response = await request(app).post("/api/downloaders/test").send({});
      expect(response.status).toBe(400);
    });

    it("should test a synology downloader payload", async () => {
      const response = await request(app).post("/api/downloaders/test").send({
        type: "synology",
        url: "https://example.com",
        username: "admin",
        password: "secret",
      });

      expect(response.status).toBe(200);
      expect(DownloaderManager.testDownloader).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "synology",
          url: "https://example.com",
        })
      );
    });

    it("passes the insecure LAN opt-in through to the downloader test", async () => {
      const response = await request(app).post("/api/downloaders/test").send({
        type: "synology",
        url: "http://192.168.1.10:5000",
        allowInsecureLan: true,
      });

      expect(response.status).toBe(200);
      expect(DownloaderManager.testDownloader).toHaveBeenCalledWith(
        expect.objectContaining({ allowInsecureLan: true })
      );
    });

    it("should reject a non-boolean allowSelfSignedCertificate", async () => {
      const response = await request(app).post("/api/downloaders/test").send({
        type: "synology",
        url: "https://example.com",
        allowSelfSignedCertificate: "false",
      });

      expect(response.status).toBe(400);
      expect(DownloaderManager.testDownloader).not.toHaveBeenCalled();
    });

    it("should accept an omitted allowSelfSignedCertificate and default it to false", async () => {
      const response = await request(app).post("/api/downloaders/test").send({
        type: "synology",
        url: "https://example.com",
      });

      expect(response.status).toBe(200);
      expect(DownloaderManager.testDownloader).toHaveBeenCalledWith(
        expect.objectContaining({ allowSelfSignedCertificate: false })
      );
    });
  });

  // ─── Download details route ───
  describe("GET /api/downloaders/:id/downloads/:downloadId/details", () => {
    it("should return download details", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue({ id: "dl-1" } as unknown as Downloader);
      vi.mocked(DownloaderManager.getDownloadDetails).mockResolvedValue({ id: "d-1" } as any);

      const response = await request(app).get("/api/downloaders/dl-1/downloads/d-1/details");
      expect(response.status).toBe(200);
    });

    it("should return 404 for missing downloader", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(null as any);
      const response = await request(app).get("/api/downloaders/nonexistent/downloads/d-1/details");
      expect(response.status).toBe(404);
    });

    it("should return 404 for missing download details", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue({ id: "dl-1" } as unknown as Downloader);
      vi.mocked(DownloaderManager.getDownloadDetails).mockResolvedValue(null as any);

      const response = await request(app).get("/api/downloaders/dl-1/downloads/d-missing/details");
      expect(response.status).toBe(404);
    });
  });

  // ─── Link-only download link route ───
  describe("GET /api/downloaders/:id/downloads/:downloadId/link", () => {
    const linkOnlyDownloader = {
      id: "tb-1",
      type: "torbox",
      settings: JSON.stringify({ fetchMode: "linkOnly" }),
    } as unknown as Downloader;

    it("returns a fresh link without caching it", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(linkOnlyDownloader);
      vi.mocked(DownloaderManager.getRemoteDownloadUrl).mockResolvedValue("https://cdn.example/x");

      const response = await request(app).get("/api/downloaders/tb-1/downloads/7/link");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ url: "https://cdn.example/x" });
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("returns 404 for a missing downloader", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(undefined);
      const response = await request(app).get("/api/downloaders/nope/downloads/7/link");
      expect(response.status).toBe(404);
    });

    it("refuses downloaders that are not link-only", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue({
        id: "tb-2",
        type: "torbox",
        settings: JSON.stringify({ fetchMode: "local" }),
      } as unknown as Downloader);
      const response = await request(app).get("/api/downloaders/tb-2/downloads/7/link");
      expect(response.status).toBe(400);
    });

    it("returns 404 while no link is available", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(linkOnlyDownloader);
      vi.mocked(DownloaderManager.getRemoteDownloadUrl).mockResolvedValue(null);
      const response = await request(app).get("/api/downloaders/tb-1/downloads/7/link");
      expect(response.status).toBe(404);
    });

    it("returns 500 when the lookup fails", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(linkOnlyDownloader);
      vi.mocked(DownloaderManager.getRemoteDownloadUrl).mockRejectedValue(new Error("boom"));
      const response = await request(app).get("/api/downloaders/tb-1/downloads/7/link");
      expect(response.status).toBe(500);
    });
  });

  // ─── Prowlarr sync ───
  describe("POST /api/indexers/prowlarr/sync", () => {
    it("should return 400 for missing url/apiKey", async () => {
      const response = await request(app).post("/api/indexers/prowlarr/sync").send({});
      expect(response.status).toBe(400);
    });

    it("passes the dialog's global settings to the Prowlarr client", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({
          url: "http://192.168.1.10:9696",
          apiKey: "key",
          allowInsecureLan: false,
          priority: 5,
          categories: ["4000", "4050"],
        });

      expect(response.status).toBe(200);
      expect(prowlarrClient.getIndexers).toHaveBeenCalledWith("http://192.168.1.10:9696", "key", {
        allowInsecureLan: false,
        priority: 5,
        categories: ["4000", "4050"],
      });
    });

    const savedSettings = {
      url: "http://192.168.1.10:9696",
      apiKey: "saved-key",
      allowInsecureLan: true,
      priority: 5,
      categories: ["4050"],
    };

    it("remembers the dialog values after a successful sync", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({
          url: "http://192.168.1.10:9696",
          apiKey: "key",
          allowInsecureLan: true,
          priority: 5,
          categories: ["4050"],
        });

      expect(saveProwlarrSyncSettings).toHaveBeenCalledWith({
        url: "http://192.168.1.10:9696",
        apiKey: "key",
        allowInsecureLan: true,
        priority: 5,
        categories: ["4050"],
      });
    });

    it("returns the saved settings without the API key", async () => {
      vi.mocked(loadProwlarrSyncSettings).mockResolvedValueOnce(savedSettings);

      const response = await request(app).get("/api/indexers/prowlarr/settings");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ...savedSettings, apiKey: "********" });
      expect(JSON.stringify(response.body)).not.toContain("saved-key");
    });

    it("uses the saved key when the dialog sends the placeholder for the saved URL", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      vi.mocked(loadProwlarrSyncSettings).mockResolvedValueOnce(savedSettings);

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://192.168.1.10:9696", apiKey: "********" });

      expect(response.status).toBe(200);
      expect(prowlarrClient.getIndexers).toHaveBeenCalledWith(
        "http://192.168.1.10:9696",
        "saved-key",
        expect.anything()
      );
    });

    it("never sends the saved key to a different URL", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      vi.mocked(loadProwlarrSyncSettings).mockResolvedValueOnce(savedSettings);

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://attacker.example:9696", apiKey: "********" });

      expect(response.status).toBe(400);
      expect(prowlarrClient.getIndexers).not.toHaveBeenCalled();
    });

    it("answers a rejected Prowlarr API key with a 400 and a clear message", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      vi.mocked(prowlarrClient.getIndexers).mockRejectedValueOnce(
        new ProwlarrRequestError(401, "Unauthorized")
      );

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://192.168.1.10:9696", apiKey: "wrong" });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/rejected the API key/);
    });

    it("answers an unreachable Prowlarr with a 502", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      vi.mocked(prowlarrClient.getIndexers).mockRejectedValueOnce(
        new ProwlarrRequestError(0, "connect ECONNREFUSED")
      );

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://192.168.1.10:9696", apiKey: "key" });

      expect(response.status).toBe(502);
      expect(response.body.error).toMatch(/Could not reach Prowlarr/);
    });

    it("answers a Prowlarr outage with a 502", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
      vi.mocked(prowlarrClient.getIndexers).mockRejectedValueOnce(
        new ProwlarrRequestError(503, "Service Unavailable")
      );

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://192.168.1.10:9696", apiKey: "key" });

      expect(response.status).toBe(502);
      expect(response.body.error).toMatch(/HTTP 503/);
    });

    it("says why a Prowlarr URL was refused", async () => {
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(false);

      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://169.254.169.254", apiKey: "key" });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/^Invalid or unsafe URL: the address is blocked/);
    });

    it.each([
      ["a priority out of range", { priority: 0 }],
      ["a non-boolean insecure LAN flag", { allowInsecureLan: "true" }],
      ["a non-numeric category", { categories: ["PC"] }],
    ])("rejects %s", async (_label, extra) => {
      const response = await request(app)
        .post("/api/indexers/prowlarr/sync")
        .send({ url: "http://192.168.1.10:9696", apiKey: "key", ...extra });

      expect(response.status).toBe(400);
      expect(prowlarrClient.getIndexers).not.toHaveBeenCalled();
    });
  });

  // ─── Release Blacklist routes ───
  describe("Release Blacklist routes", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";
    const mockGame = { id: gameId, userId: "user-1", title: "Test Game" };
    const blacklistEntry = {
      id: "bl-1",
      gameId,
      releaseTitle: "Test Game-SKIDROW",
      createdAt: new Date().toISOString(),
    };

    describe("POST /api/games/:gameId/blacklist", () => {
      it("should add a release to the blacklist", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.addReleaseBlacklist).mockResolvedValue(blacklistEntry as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(201);
        expect(response.body).toMatchObject({ releaseTitle: "Test Game-SKIDROW" });
      });

      it("should return 400 for missing releaseTitle", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);

        const response = await request(app).post(`/api/games/${gameId}/blacklist`).send({});

        expect(response.status).toBe(400);
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(403);
      });

      it("should return 404 when game not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(undefined as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(404);
      });

      it("should return 400 when releaseTitle exceeds 500 characters", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "a".repeat(501) });
        expect(response.status).toBe(400);
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.addReleaseBlacklist).mockRejectedValue(new Error("DB error"));
        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });
        expect(response.status).toBe(500);
      });
    });

    describe("GET /api/games/:gameId/blacklist", () => {
      it("should return blacklist entries for a game", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.getReleaseBlacklist).mockResolvedValue([blacklistEntry] as any);

        const response = await request(app).get(`/api/games/${gameId}/blacklist`);

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].releaseTitle).toBe("Test Game-SKIDROW");
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app).get(`/api/games/${gameId}/blacklist`);

        expect(response.status).toBe(403);
      });

      it("should return 404 when game not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(undefined as any);
        const response = await request(app).get(`/api/games/${gameId}/blacklist`);
        expect(response.status).toBe(404);
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.getReleaseBlacklist).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get(`/api/games/${gameId}/blacklist`);
        expect(response.status).toBe(500);
      });
    });

    describe("DELETE /api/games/:gameId/blacklist/:id", () => {
      it("should remove a blacklist entry", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.removeReleaseBlacklist).mockResolvedValue(true);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);

        expect(response.status).toBe(204);
      });

      it("should return 404 when entry not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.removeReleaseBlacklist).mockResolvedValue(false);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/nonexistent`);

        expect(response.status).toBe(404);
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);

        expect(response.status).toBe(403);
      });

      it("should return 404 when game not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(undefined as any);
        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);
        expect(response.status).toBe(404);
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.removeReleaseBlacklist).mockRejectedValue(new Error("DB error"));
        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);
        expect(response.status).toBe(500);
      });
    });

    describe("GET /api/blacklist", () => {
      it("should return all blacklist entries for the user", async () => {
        const entries = [{ ...blacklistEntry, gameTitle: "Test Game" }];
        vi.mocked(storage.getAllReleaseBlacklists).mockResolvedValue(entries as any);

        const response = await request(app).get("/api/blacklist");

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].gameTitle).toBe("Test Game");
      });

      it("should return empty array when no entries", async () => {
        vi.mocked(storage.getAllReleaseBlacklists).mockResolvedValue([]);

        const response = await request(app).get("/api/blacklist");

        expect(response.status).toBe(200);
        expect(response.body).toEqual([]);
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.getAllReleaseBlacklists).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get("/api/blacklist");
        expect(response.status).toBe(500);
      });
    });
  });

  // ─── Search with blacklist filtering ───
  describe("GET /api/search - blacklist filtering", () => {
    it("should filter blacklisted releases when gameId belongs to user", async () => {
      const mockGame = { id: "game-1", userId: "user-1", title: "Test Game" };
      vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
      vi.mocked(storage.getReleaseBlacklistSet).mockResolvedValue(new Set(["Test Game-SKIDROW"]));
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Test Game-SKIDROW",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-CODEX",
            link: "http://example.com/2",
            downloadType: "torrent" as const,
          },
        ],
        total: 2,
        errors: [],
      });

      const response = await request(app).get("/api/search?query=Test+Game&gameId=game-1");

      expect(response.status).toBe(200);
      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].title).toBe("Test Game-CODEX");
      expect(storage.getReleaseBlacklistSet).toHaveBeenCalledWith("game-1");
    });

    it("attaches a score to each result and ranks the sequel last", async () => {
      const mockGame = { id: "game-1", userId: "user-1", title: "Dishonored" };
      vi.mocked(storage.getGame).mockResolvedValue(
        mockGame as Awaited<ReturnType<typeof storage.getGame>>
      );
      vi.mocked(storage.getReleaseBlacklistSet).mockResolvedValue(new Set());
      const profile = {
        id: "p1",
        userId: "user-1",
        minScore: 0,
        protocolPreference: "either",
        requiredTerms: [],
        ignoredTerms: [],
        minSeeders: 0,
        maxSizeBytes: null,
        builtInOverrides: {},
        formatScores: {},
      };
      Object.assign(storage, {
        getReleaseProfile: vi.fn().mockResolvedValue(profile),
        getCustomFormats: vi.fn().mockResolvedValue([]),
      });
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Dishonored.2-CODEX",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
            category: [],
          },
          {
            title: "Dishonored-CODEX",
            link: "http://example.com/2",
            downloadType: "torrent" as const,
            category: [],
          },
        ],
        total: 2,
        errors: [],
      });

      try {
        const response = await request(app).get("/api/search?query=Dishonored&gameId=game-1");

        expect(response.status).toBe(200);
        expect(response.body.items.map((i: { title: string }) => i.title)).toEqual([
          "Dishonored-CODEX",
          "Dishonored.2-CODEX",
        ]);
        expect(response.body.items[0].evaluation).toMatchObject({
          accepted: true,
          titleMatch: "exact",
        });
        expect(response.body.items[1].evaluation).toMatchObject({
          accepted: false,
          titleMatch: "sequel",
        });
      } finally {
        Reflect.deleteProperty(storage, "getReleaseProfile");
        Reflect.deleteProperty(storage, "getCustomFormats");
      }
    });

    // storage mock that lets release scoring load; without it scoring fails and results stay unscored
    const mockScoringStorage = () => {
      Object.assign(storage, {
        getReleaseProfile: vi.fn().mockResolvedValue({
          id: "p1",
          userId: "user-1",
          minScore: 0,
          protocolPreference: "either",
          requiredTerms: [],
          ignoredTerms: [],
          minSeeders: 0,
          maxSizeBytes: null,
          builtInOverrides: {},
          formatScores: {},
        }),
        getCustomFormats: vi.fn().mockResolvedValue([]),
      });
    };
    const clearScoringStorage = () => {
      Reflect.deleteProperty(storage, "getReleaseProfile");
      Reflect.deleteProperty(storage, "getCustomFormats");
    };

    it("keeps the game's blacklisted releases, marked risky", async () => {
      const mockGame = { id: "game-1", userId: "user-1", title: "Test Game" };
      vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
      vi.mocked(storage.getReleaseBlacklistSet).mockResolvedValue(
        new Set(["Test Game-SKIDROW", "Test Game-PLAZA"])
      );
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Test Game-SKIDROW",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-PLAZA",
            link: "http://example.com/2",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-CODEX",
            link: "http://example.com/3",
            downloadType: "torrent" as const,
          },
        ],
        total: 3,
        errors: [],
      });

      mockScoringStorage();
      let response;
      try {
        response = await request(app).get("/api/search?query=Test+Game&gameId=game-1");
      } finally {
        clearScoringStorage();
      }

      expect(response.status).toBe(200);
      expect(response.body.items).toHaveLength(3);
      const byTitle = Object.fromEntries(
        response.body.items.map((i: { title: string }) => [i.title, i])
      );
      expect(byTitle["Test Game-SKIDROW"].blacklisted).toBe(true);
      expect(byTitle["Test Game-PLAZA"].blacklisted).toBe(true);
      expect(byTitle["Test Game-SKIDROW"].trust.level).toBe("risky");
      expect(
        byTitle["Test Game-SKIDROW"].trust.reasons.map((r: { code: string }) => r.code)
      ).toContain("blacklisted");
      expect(byTitle["Test Game-CODEX"].blacklisted).toBeUndefined();
      expect(byTitle["Test Game-CODEX"].trust.level).not.toBe("risky");
      expect(response.body.blacklistedCount).toBeUndefined();
    });

    it("should not filter when game belongs to another user", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "other-user",
        title: "Test Game",
      } as any);
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Test Game-SKIDROW",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
          },
        ],
        total: 1,
        errors: [],
      });

      const response = await request(app).get("/api/search?query=Test+Game&gameId=game-1");

      expect(response.status).toBe(200);
      expect(response.body.items).toHaveLength(1);
      expect(storage.getReleaseBlacklistSet).not.toHaveBeenCalled();
    });

    it("should apply the global release-name blacklist without a gameId", async () => {
      vi.mocked(storage.getUserSettings).mockResolvedValue({
        releaseNameBlacklist: '["hypervisor"]',
      } as any);
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Test Game-HYPERVISOR",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-CODEX",
            link: "http://example.com/2",
            downloadType: "torrent" as const,
          },
        ],
        total: 2,
        errors: [],
      });

      const response = await request(app).get("/api/search?query=Test+Game");

      expect(response.status).toBe(200);
      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0].title).toBe("Test Game-CODEX");
      expect(response.body.blacklistedCount).toBe(1);
      expect(storage.getReleaseBlacklistSet).not.toHaveBeenCalled();
    });

    it("should combine the global and per-game blacklists", async () => {
      vi.mocked(storage.getUserSettings).mockResolvedValue({
        releaseNameBlacklist: '["HYPERVISOR"]',
      } as any);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        title: "Test Game",
      } as any);
      vi.mocked(storage.getReleaseBlacklistSet).mockResolvedValue(new Set(["Test Game-SKIDROW"]));
      vi.mocked(searchAllIndexers).mockResolvedValue({
        items: [
          {
            title: "Test Game-hypervisor",
            link: "http://example.com/1",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-SKIDROW",
            link: "http://example.com/2",
            downloadType: "torrent" as const,
          },
          {
            title: "Test Game-CODEX",
            link: "http://example.com/3",
            downloadType: "torrent" as const,
          },
        ],
        total: 3,
        errors: [],
      });

      mockScoringStorage();
      let response;
      try {
        response = await request(app).get("/api/search?query=Test+Game&gameId=game-1");
      } finally {
        clearScoringStorage();
      }

      expect(response.status).toBe(200);
      expect(response.body.items.map((i: { title: string }) => i.title)).toEqual([
        "Test Game-SKIDROW",
        "Test Game-CODEX",
      ]);
      expect(response.body.blacklistedCount).toBe(1);
    });
  });

  // ─── POST /api/downloads/claim-batch ───
  const importConfigWith = (enablePostProcessing: boolean) =>
    ({ enablePostProcessing }) as Awaited<ReturnType<typeof storage.getImportConfig>>;

  describe("POST /api/downloads/claim", () => {
    beforeEach(() => {
      vi.mocked(storage.getImportConfig).mockResolvedValue(importConfigWith(false));
    });

    it("returns 400 when the request body fails schema validation", async () => {
      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "",
        downloadHash: "x",
        downloadTitle: "x",
        currentStatus: "x",
        category: "main",
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request");
    });

    it("persists a mixed-case Usenet id verbatim instead of lowercasing it", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      mockSabnzbdClaimTarget();
      vi.mocked(storage.addGameDownload).mockResolvedValue(undefined as any);

      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "dl-1",
        downloadHash: USENET_MIXED_CASE_ID,
        downloadTitle: "My Game",
        currentStatus: "downloading",
        category: "main",
        gameId: "game-1",
      });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ downloadHash: USENET_MIXED_CASE_ID })
      );
    });

    it("keeps a finished download tracked as downloading when post-processing is on", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      vi.mocked(storage.getImportConfig).mockResolvedValue(importConfigWith(true));
      mockSabnzbdClaimTarget();
      vi.mocked(storage.addGameDownload).mockResolvedValue(undefined as any);

      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "dl-1",
        downloadHash: USENET_MIXED_CASE_ID,
        downloadTitle: "My Game",
        currentStatus: "completed",
        category: "main",
        gameId: "game-1",
      });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ status: "downloading" })
      );
    });

    it("stores the category picked for the claimed download", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      mockSabnzbdClaimTarget();
      vi.mocked(storage.addGameDownload).mockResolvedValue(undefined as any);

      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "dl-1",
        downloadHash: USENET_MIXED_CASE_ID,
        downloadTitle: "Expansion.Name.v5.0",
        currentStatus: "downloading",
        category: "dlc",
        gameId: "game-1",
      });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ category: "dlc" })
      );
    });

    it("rejects a claim as a duplicate when the mixed-case Usenet id is already tracked", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(
        new Set([`dl-1:${USENET_MIXED_CASE_ID}`])
      );

      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "dl-1",
        downloadHash: USENET_MIXED_CASE_ID,
        downloadTitle: "My Game",
        currentStatus: "downloading",
        category: "main",
        gameId: "game-1",
      });

      expect(res.status).toBe(409);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });

    it("rejects a claim as a duplicate when a legacy tracked torrent hash differs only by case", async () => {
      const hashUpper = "A".repeat(40);
      const hashLower = "a".repeat(40);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set([`dl-1:${hashUpper}`]));

      const res = await request(app).post("/api/downloads/claim").send({
        downloaderId: "dl-1",
        downloadHash: hashLower,
        downloadTitle: "My Game",
        currentStatus: "downloading",
        category: "main",
        gameId: "game-1",
      });

      expect(res.status).toBe(409);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/downloads/claim-batch", () => {
    const validItem = {
      downloaderId: "dl-1",
      downloadHash: "abc123",
      downloadTitle: "My Game",
      currentStatus: "completed",
      category: "main",
      gameId: "game-1",
    };

    beforeEach(() => {
      vi.mocked(storage.createImportTask).mockResolvedValue({ id: "task-1" } as any);
      vi.mocked(storage.startImportTask).mockResolvedValue(undefined);
      vi.mocked(storage.updateImportTask).mockResolvedValue(undefined);
      vi.mocked(storage.addImportTaskItemsBatch).mockResolvedValue([]);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set());
      vi.mocked(storage.getDownloader).mockResolvedValue({
        id: "dl-1",
        type: "qbittorrent",
      } as any);
      vi.mocked(storage.addGameDownload).mockResolvedValue(undefined);
      vi.mocked(storage.getImportConfig).mockResolvedValue(importConfigWith(false));
    });

    it("returns 400 when items is missing", async () => {
      const res = await request(app).post("/api/downloads/claim-batch").send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("items must be a non-empty array");
    });

    it("returns 400 when items is an empty array", async () => {
      const res = await request(app).post("/api/downloads/claim-batch").send({ items: [] });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("items must be a non-empty array");
    });

    it("returns 400 when an item fails schema validation", async () => {
      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({
          items: [
            {
              downloaderId: "",
              downloadHash: "x",
              downloadTitle: "x",
              currentStatus: "x",
              category: "main",
            },
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid item in batch");
    });

    it("returns success when gameId resolves and download is added", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        status: "wanted",
      } as any);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.addedCount).toBe(1);
      expect(res.body.failedCount).toBe(0);
      expect(storage.addGameDownload).toHaveBeenCalled();
    });

    it("marks item skipped when download hash is already tracked", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set(["dl-1:abc123"]));

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.skippedCount).toBe(1);
      expect(res.body.addedCount).toBe(0);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });

    it("keeps a finished download tracked as downloading when post-processing is on so it gets imported", async () => {
      vi.mocked(storage.getImportConfig).mockResolvedValue(importConfigWith(true));
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        status: "wanted",
      } as any);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.addedCount).toBe(1);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ status: "downloading" })
      );
      expect(storage.updateGameStatus).toHaveBeenCalledWith("game-1", { status: "downloading" });
    });

    it("stores a finished download as completed when post-processing is off", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        status: "wanted",
      } as any);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ status: "completed" })
      );
      expect(storage.updateGameStatus).toHaveBeenCalledWith("game-1", { status: "owned" });
    });

    it("marks item failed when gameId game is not found", async () => {
      vi.mocked(storage.getGame).mockResolvedValue(undefined);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.failedCount).toBe(1);
      expect(res.body.addedCount).toBe(0);
    });

    it("marks item failed when game belongs to a different user", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "other-user",
        status: "owned",
      } as any);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.failedCount).toBe(1);
    });

    it("marks item failed when downloader is not found", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        status: "wanted",
      } as any);
      vi.mocked(storage.getDownloader).mockResolvedValue(undefined);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [validItem] });

      expect(res.status).toBe(200);
      expect(res.body.failedCount).toBe(1);
    });

    it("links existing game when newGame igdbId matches a game in the collection", async () => {
      vi.mocked(storage.getGameByIgdbId).mockResolvedValue({
        id: "existing-game",
        userId: "user-1",
        status: "wanted",
      } as any);

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({
          items: [
            {
              downloaderId: "dl-1",
              downloadHash: "abc123",
              downloadTitle: "Known Game",
              currentStatus: "completed",
              category: "main",
              newGame: { igdbId: 9999, title: "Known Game" },
            },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.addedCount).toBe(1);
      expect(storage.addGame).not.toHaveBeenCalled();
      expect(storage.addGameDownload).toHaveBeenCalled();
    });

    it("updates game status to owned when category is main and download is completed", async () => {
      vi.mocked(storage.getGame).mockResolvedValue({
        id: "game-1",
        userId: "user-1",
        status: "downloading",
      } as any);

      await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [{ ...validItem, currentStatus: "completed" }] });

      expect(storage.updateGameStatus).toHaveBeenCalledWith("game-1", { status: "owned" });
    });

    it("persists a mixed-case Usenet id verbatim instead of lowercasing it", async () => {
      mockSabnzbdClaimTarget();

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [{ ...validItem, downloadHash: USENET_MIXED_CASE_ID }] });

      expect(res.status).toBe(200);
      expect(res.body.addedCount).toBe(1);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ downloadHash: USENET_MIXED_CASE_ID })
      );
    });

    it("skips a mixed-case Usenet id only when the tracked key matches exactly", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(
        new Set([`dl-1:${USENET_MIXED_CASE_ID}`])
      );

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [{ ...validItem, downloadHash: USENET_MIXED_CASE_ID }] });

      expect(res.status).toBe(200);
      expect(res.body.skippedCount).toBe(1);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });

    it("skips as a duplicate when a legacy tracked torrent hash differs only by case", async () => {
      const hashUpper = "A".repeat(40);
      const hashLower = "a".repeat(40);
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(new Set([`dl-1:${hashUpper}`]));

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [{ ...validItem, downloadHash: hashLower }] });

      expect(res.status).toBe(200);
      expect(res.body.skippedCount).toBe(1);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });

    it("does not skip a differently-cased Usenet id as a false duplicate", async () => {
      vi.mocked(storage.getTrackedDownloadKeys).mockResolvedValue(
        new Set(["dl-1:SABnzbd_nzo_aBcDeF"])
      );
      mockSabnzbdClaimTarget();

      const res = await request(app)
        .post("/api/downloads/claim-batch")
        .send({ items: [{ ...validItem, downloadHash: USENET_MIXED_CASE_ID }] });

      expect(res.status).toBe(200);
      expect(res.body.addedCount).toBe(1);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ downloadHash: USENET_MIXED_CASE_ID })
      );
    });
  });

  // ─── Discord Settings ───
  describe("Discord settings", () => {
    describe("GET /api/settings/discord", () => {
      it("should return configured: true and a masked webhook URL when set", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue(
          "https://discord.com/api/webhooks/123/abc"
        );
        const response = await request(app).get("/api/settings/discord");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          configured: true,
          webhookUrl: "********",
        });
      });

      it("should return configured: false when webhook URL is empty", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue("");
        const response = await request(app).get("/api/settings/discord");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ configured: false });
      });

      it("should return configured: false when webhook URL is null", async () => {
        vi.mocked(storage.getSystemConfig).mockResolvedValue(null);
        const response = await request(app).get("/api/settings/discord");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ configured: false });
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.getSystemConfig).mockRejectedValue(new Error("DB error"));
        const response = await request(app).get("/api/settings/discord");
        expect(response.status).toBe(500);
      });
    });

    describe("POST /api/settings/discord", () => {
      it("should save a valid discord.com webhook URL", async () => {
        vi.mocked(storage.setSystemConfig).mockResolvedValue(undefined);
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "https://discord.com/api/webhooks/123/abc" });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true });
        expect(storage.setSystemConfig).toHaveBeenCalledWith(
          "discord.webhookUrl",
          "https://discord.com/api/webhooks/123/abc"
        );
      });

      it("should save a valid discordapp.com webhook URL", async () => {
        vi.mocked(storage.setSystemConfig).mockResolvedValue(undefined);
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "https://discordapp.com/api/webhooks/123/abc" });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true });
      });

      it("should return 400 for an invalid webhook URL", async () => {
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "https://evil.com/steal" });
        expect(response.status).toBe(400);
        expect(response.body.error).toMatch(/invalid/i);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should reject SSRF payload bypassing string matching", async () => {
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "https://discord.com@127.0.0.1/api/webhooks/123/abc" });
        expect(response.status).toBe(400);
        expect(response.body.error).toMatch(/invalid/i);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should reject a non-HTTPS webhook URL", async () => {
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "http://discord.com/api/webhooks/123/abc" });
        expect(response.status).toBe(400);
        expect(response.body.error).toMatch(/invalid/i);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should clear the webhook URL when empty string is sent", async () => {
        vi.mocked(storage.setSystemConfig).mockResolvedValue(undefined);
        const response = await request(app).post("/api/settings/discord").send({ webhookUrl: "" });
        expect(response.status).toBe(200);
        expect(storage.setSystemConfig).toHaveBeenCalledWith("discord.webhookUrl", "");
      });

      it("should keep the existing webhook URL unchanged when the masked sentinel is sent", async () => {
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "********" });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true });
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.setSystemConfig).mockRejectedValue(new Error("DB error"));
        const response = await request(app)
          .post("/api/settings/discord")
          .send({ webhookUrl: "https://discord.com/api/webhooks/123/abc" });
        expect(response.status).toBe(500);
      });
    });
  });

  // ─── Downloader Debug Logging ───
  describe("Downloader debug logging settings", () => {
    afterEach(async () => {
      const { setCachedDownloaderDebugLogging } = await import("../downloaders/debug-logging.js");
      setCachedDownloaderDebugLogging(false);
    });

    describe("GET /api/downloaders/debug-logging", () => {
      it("should return the current in-memory toggle state", async () => {
        const { setCachedDownloaderDebugLogging } = await import("../downloaders/debug-logging.js");
        setCachedDownloaderDebugLogging(true);

        const response = await request(app).get("/api/downloaders/debug-logging");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ enabled: true });
      });

      it("should default to disabled", async () => {
        const response = await request(app).get("/api/downloaders/debug-logging");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ enabled: false });
      });

      it("should return 500 when reading the setting throws", async () => {
        const debugLogging = await import("../downloaders/debug-logging.js");
        vi.spyOn(debugLogging, "isDownloaderDebugLoggingEnabled").mockImplementation(() => {
          throw new Error("cache read boom");
        });

        const response = await request(app).get("/api/downloaders/debug-logging");
        expect(response.status).toBe(500);

        vi.restoreAllMocks();
      });
    });

    describe("PUT /api/downloaders/debug-logging", () => {
      it("should persist and cache the enabled state", async () => {
        vi.mocked(storage.setSystemConfig).mockResolvedValue(undefined);

        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: true });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ enabled: true });
        expect(storage.setSystemConfig).toHaveBeenCalledWith("downloaders.debugLogging", "true");

        const { isDownloaderDebugLoggingEnabled } = await import("../downloaders/debug-logging.js");
        expect(isDownloaderDebugLoggingEnabled()).toBe(true);
      });

      it("should persist the disabled state", async () => {
        vi.mocked(storage.setSystemConfig).mockResolvedValue(undefined);

        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: false });

        expect(response.status).toBe(200);
        expect(storage.setSystemConfig).toHaveBeenCalledWith("downloaders.debugLogging", "false");
      });

      it("should return 400 when enabled is not a boolean", async () => {
        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: "yes" });
        expect(response.status).toBe(400);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it('should return 400 when enabled is the string "false"', async () => {
        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: "false" });
        expect(response.status).toBe(400);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it('should return 400 when enabled is the string "0"', async () => {
        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: "0" });
        expect(response.status).toBe(400);
        expect(storage.setSystemConfig).not.toHaveBeenCalled();
      });

      it("should return 500 on storage error", async () => {
        vi.mocked(storage.setSystemConfig).mockRejectedValue(new Error("DB error"));
        const response = await request(app)
          .put("/api/downloaders/debug-logging")
          .send({ enabled: true });
        expect(response.status).toBe(500);
      });
    });
  });

  // ─── Discord Share ───
  describe("POST /api/stats/discord-share", () => {
    const validImageDataUrl =
      "data:image/png;base64," + Buffer.from("fake-png-data").toString("base64");

    beforeEach(() => {
      vi.spyOn(ssrfModule, "safeFetch").mockReset();
    });

    it("should return 400 when no webhook is configured", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(null);
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: validImageDataUrl });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/not configured/i);
    });

    it("should return 400 when webhook URL is invalid in DB", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue("https://evil.com/webhook");
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: validImageDataUrl });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/invalid/i);
    });

    it("should return 400 when no image is provided", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(
        "https://discord.com/api/webhooks/123/abc"
      );
      const response = await request(app).post("/api/stats/discord-share").send({});
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/no image/i);
    });

    it("should return 400 for malformed image data", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(
        "https://discord.com/api/webhooks/123/abc"
      );
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: "not-a-valid-data-url" });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/invalid image/i);
    });

    it("should post to Discord and return success", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(
        "https://discord.com/api/webhooks/123/abc"
      );
      vi.mocked(ssrfModule.safeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
      });
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: validImageDataUrl, message: "My stats" });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true });
      expect(ssrfModule.safeFetch).toHaveBeenCalledWith(
        "https://discord.com/api/webhooks/123/abc",
        expect.objectContaining({ method: "POST" })
      );
    });

    it("should return 502 when Discord rejects the request", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(
        "https://discord.com/api/webhooks/123/abc"
      );
      vi.mocked(ssrfModule.safeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: false,
        status: 400,
        text: vi.fn().mockResolvedValue("Bad Request"),
      });
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: validImageDataUrl });
      expect(response.status).toBe(502);
      expect(response.body.error).toMatch(/discord/i);
    });

    it("should return 500 on unexpected error", async () => {
      vi.mocked(storage.getSystemConfig).mockRejectedValue(new Error("DB error"));
      const response = await request(app)
        .post("/api/stats/discord-share")
        .send({ image: validImageDataUrl });
      expect(response.status).toBe(500);
    });
  });
  // ─── Release Blacklist routes ───
  describe("Release Blacklist routes", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";
    const mockGame = { id: gameId, userId: "user-1", title: "Test Game" };
    const blacklistEntry = {
      id: "bl-1",
      gameId,
      releaseTitle: "Test Game-SKIDROW",
      createdAt: new Date().toISOString(),
    };

    describe("POST /api/games/:gameId/blacklist", () => {
      it("should add a release to the blacklist", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.addReleaseBlacklist).mockResolvedValue(blacklistEntry as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(201);
        expect(response.body).toMatchObject({ releaseTitle: "Test Game-SKIDROW" });
      });

      it("clears any pending AI auto-download hold for the blacklisted release", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.addReleaseBlacklist).mockResolvedValue(blacklistEntry as any);

        await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        // clearAiAutoDownloadHold is fired-and-forgotten (not awaited by the route), so
        // give its microtask a tick to run before asserting.
        await new Promise((resolve) => setImmediate(resolve));
        expect(storage.clearAiAutoDownloadHold).toHaveBeenCalledWith(
          gameId,
          normalizeTitle("Test Game-SKIDROW")
        );
      });

      it("should return 400 for missing releaseTitle", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);

        const response = await request(app).post(`/api/games/${gameId}/blacklist`).send({});

        expect(response.status).toBe(400);
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(403);
      });

      it("should return 404 when game not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(undefined as any);

        const response = await request(app)
          .post(`/api/games/${gameId}/blacklist`)
          .send({ releaseTitle: "Test Game-SKIDROW" });

        expect(response.status).toBe(404);
      });
    });

    describe("GET /api/games/:gameId/blacklist", () => {
      it("should return blacklist entries for a game", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.getReleaseBlacklist).mockResolvedValue([blacklistEntry] as any);

        const response = await request(app).get(`/api/games/${gameId}/blacklist`);

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].releaseTitle).toBe("Test Game-SKIDROW");
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app).get(`/api/games/${gameId}/blacklist`);

        expect(response.status).toBe(403);
      });
    });

    describe("DELETE /api/games/:gameId/blacklist/:id", () => {
      it("should remove a blacklist entry", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.removeReleaseBlacklist).mockResolvedValue(true);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);

        expect(response.status).toBe(204);
      });

      it("should return 404 when entry not found", async () => {
        vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
        vi.mocked(storage.removeReleaseBlacklist).mockResolvedValue(false);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/nonexistent`);

        expect(response.status).toBe(404);
      });

      it("should return 403 when game belongs to another user", async () => {
        vi.mocked(storage.getGame).mockResolvedValue({ ...mockGame, userId: "other-user" } as any);

        const response = await request(app).delete(`/api/games/${gameId}/blacklist/bl-1`);

        expect(response.status).toBe(403);
      });
    });

    describe("GET /api/blacklist", () => {
      it("should return all blacklist entries for the user", async () => {
        const entries = [{ ...blacklistEntry, gameTitle: "Test Game" }];
        vi.mocked(storage.getAllReleaseBlacklists).mockResolvedValue(entries as any);

        const response = await request(app).get("/api/blacklist");

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].gameTitle).toBe("Test Game");
      });

      it("should return empty array when no entries", async () => {
        vi.mocked(storage.getAllReleaseBlacklists).mockResolvedValue([]);

        const response = await request(app).get("/api/blacklist");

        expect(response.status).toBe(200);
        expect(response.body).toEqual([]);
      });
    });
  });

  // ─── GET /api/games/:id/downloads ───
  describe("GET /api/games/:id/downloads", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174000";
    const mockGame = { id: gameId, userId: "user-1", title: "Test Game" };

    it("should return downloads for a game", async () => {
      const mockDownloads = [
        {
          id: "dl-1",
          gameId,
          downloaderId: "d-1",
          downloaderName: "qBit",
          downloadHash: "abc",
          downloadTitle: "Game-SKIDROW",
          status: "downloading",
          downloadType: "torrent",
          fileSize: null,
          addedAt: new Date(),
          completedAt: null,
        },
      ];
      vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
      vi.mocked(storage.getDownloadsByGameId).mockResolvedValue(mockDownloads as any);

      const response = await request(app).get(`/api/games/${gameId}/downloads`);

      expect(response.status).toBe(200);
      expect(response.body).toHaveLength(1);
      expect(response.body[0].downloaderName).toBe("qBit");
      expect(storage.getDownloadsByGameId).toHaveBeenCalledWith(gameId);
    });

    it("should return empty array when game has no downloads", async () => {
      vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
      vi.mocked(storage.getDownloadsByGameId).mockResolvedValue([]);

      const response = await request(app).get(`/api/games/${gameId}/downloads`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual([]);
    });

    it("should return 400 for an invalid (non-UUID) game id", async () => {
      const response = await request(app).get("/api/games/not-a-valid-id/downloads");
      expect(response.status).toBe(400);
    });

    it("should return 500 when storage throws", async () => {
      vi.mocked(storage.getGame).mockResolvedValue(mockGame as any);
      vi.mocked(storage.getDownloadsByGameId).mockRejectedValue(new Error("DB error"));

      const response = await request(app).get(`/api/games/${gameId}/downloads`);

      expect(response.status).toBe(500);
      expect(response.body.error).toMatch(/failed to fetch game downloads/i);
    });
  });

  // ─── Apprise settings ───
  describe("Apprise settings", () => {
    const appriseState: Record<string, string | undefined> = {};

    beforeEach(() => {
      appriseState["apprise.mode"] = "api";
      appriseState["apprise.apiUrl"] = "http://apprise:8000";
      appriseState["apprise.key"] = "config-key";
      appriseState["apprise.urls"] = "discord://webhook";

      vi.mocked(storage.getSystemConfig).mockImplementation(
        async (key: string) => appriseState[key]
      );
      vi.mocked(storage.setSystemConfig).mockImplementation(async (key: string, value: string) => {
        appriseState[key] = value;
      });
      vi.mocked(appriseClient.configure).mockClear();
      vi.mocked(appriseClient.test).mockResolvedValue({ success: true });
      vi.spyOn(ssrfModule, "isSafeUrl").mockResolvedValue(true);
    });

    afterEach(() => {
      vi.mocked(storage.getSystemConfig).mockReset();
      vi.mocked(storage.setSystemConfig).mockReset();
      vi.mocked(appriseClient.configure).mockReset();
      vi.mocked(appriseClient.test).mockReset();
      vi.restoreAllMocks();
    });

    it("should return the saved mode and settings", async () => {
      const response = await request(app).get("/api/settings/apprise");

      expect(response.status).toBe(200);
      expect(response.body.mode).toBe("api");
      expect(response.body.apiUrl).toBe("http://apprise:8000");
      expect(response.body.key).toBe("config-key");
      expect(response.body.urls).toBe("discord://webhook");
    });

    it("should persist CLI mode and URLs", async () => {
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "cli", urls: "discord://webhook" });

      expect(response.status).toBe(200);
      expect(storage.setSystemConfig).toHaveBeenCalledWith("apprise.mode", "cli");
      expect(storage.setSystemConfig).toHaveBeenCalledWith("apprise.urls", "discord://webhook");
      expect(appriseClient.configure).toHaveBeenCalled();
      expect(appriseState["apprise.mode"]).toBe("cli");
    });

    it("should mask a saved API password and return the username", async () => {
      appriseState["apprise.username"] = "admin";
      appriseState["apprise.password"] = "secret";

      const response = await request(app).get("/api/settings/apprise");

      expect(response.status).toBe(200);
      expect(response.body.username).toBe("admin");
      expect(response.body.password).toBe("********");
    });

    it("should store API credentials encrypted and keep the password on a masked resubmit", async () => {
      const response = await request(app).post("/api/settings/apprise").send({
        mode: "api",
        apiUrl: "http://apprise:8000",
        key: "config-key",
        username: " admin ",
        password: "secret",
      });

      expect(response.status).toBe(200);
      expect(appriseState["apprise.username"]).toBe("admin");
      expect(appriseState["apprise.password"]).toBe("enc:v1:secret");

      const resubmit = await request(app).post("/api/settings/apprise").send({
        mode: "api",
        apiUrl: "http://apprise:8000",
        key: "config-key",
        username: "admin",
        password: "********",
      });

      expect(resubmit.status).toBe(200);
      expect(appriseState["apprise.password"]).toBe("enc:v1:secret");
    });

    it("should not decrypt the API password in CLI mode", async () => {
      appriseState["apprise.mode"] = "cli";
      appriseState["apprise.password"] = "enc:v1:secret";
      vi.mocked(decryptCredential).mockClear();

      const settings = await readAppriseSettings(storage);

      expect(settings.password).toBeNull();
      expect(decryptCredential).not.toHaveBeenCalled();
    });

    it("should still report a saved API password while CLI mode is active", async () => {
      appriseState["apprise.mode"] = "cli";
      appriseState["apprise.password"] = "enc:v1:secret";

      const response = await request(app).get("/api/settings/apprise");

      expect(response.status).toBe(200);
      expect(response.body.password).toBe("********");
    });

    it("should reject a username containing a colon", async () => {
      const response = await request(app).post("/api/settings/apprise").send({
        mode: "api",
        apiUrl: "http://apprise:8000",
        key: "config-key",
        username: "ad:min",
      });

      expect(response.status).toBe(400);
    });

    it("should reject an invalid mode", async () => {
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "invalid", apiUrl: "http://apprise:8000" });

      expect(response.status).toBe(400);
    });

    it("should reject an unsafe apiUrl", async () => {
      vi.mocked(ssrfModule.isSafeUrl).mockResolvedValueOnce(false);
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "api", apiUrl: "http://unsafe.com", key: "config-key" });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid or unsafe API URL");
      expect(storage.setSystemConfig).not.toHaveBeenCalled();
    });

    it("should pass the canonicalized apiUrl to the safety check", async () => {
      vi.mocked(ssrfModule.isSafeUrl).mockResolvedValueOnce(false);
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "api", apiUrl: "HTTP://Unsafe.COM:8000/", key: "config-key" });

      expect(response.status).toBe(400);
      expect(vi.mocked(ssrfModule.isSafeUrl).mock.calls[0]?.[0]).toBe("http://unsafe.com:8000/");
      expect(storage.setSystemConfig).not.toHaveBeenCalled();
    });

    it("should reject a CLI notification URL with an unsafe host", async () => {
      vi.mocked(ssrfModule.isSafeUrl).mockResolvedValueOnce(false);
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "cli", urls: "json://169.254.169.254/notify" });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid or unsafe notification URL");
      expect(storage.setSystemConfig).not.toHaveBeenCalled();
    });

    it("should reject TLS webhook aliases and self-hosted schemes with unsafe hosts", async () => {
      vi.mocked(ssrfModule.isSafeUrl).mockResolvedValueOnce(false);
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "cli", urls: "jsons://169.254.169.254/notify\ngotify://169.254.169.254/t" });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid or unsafe notification URL");
      expect(vi.mocked(ssrfModule.isSafeUrl).mock.calls[0]?.[0]).toBe(
        "https://169.254.169.254/notify"
      );
      expect(storage.setSystemConfig).not.toHaveBeenCalled();
    });

    it("should reject a CLI notification URL with an unsafe URL-valued plugin parameter", async () => {
      vi.mocked(ssrfModule.isSafeUrl).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const response = await request(app).post("/api/settings/apprise").send({
        mode: "cli",
        urls: "mailto://user@example.com?pgppub=http://169.254.169.254/latest/",
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid or unsafe notification URL");
      expect(vi.mocked(ssrfModule.isSafeUrl)).toHaveBeenNthCalledWith(
        2,
        "http://169.254.169.254/latest/",
        { allowPrivate: true }
      );
      expect(storage.setSystemConfig).not.toHaveBeenCalled();
    });

    it("should validate network-scheme CLI notification URLs and skip the rest", async () => {
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "cli", urls: "json://gotify.example.com/notify\ndiscord://webhook" });

      expect(response.status).toBe(200);
      expect(vi.mocked(ssrfModule.isSafeUrl)).toHaveBeenCalledWith(
        "https://gotify.example.com/notify",
        { allowPrivate: true }
      );
      expect(vi.mocked(ssrfModule.isSafeUrl)).toHaveBeenCalledTimes(1);
      expect(storage.setSystemConfig).toHaveBeenCalledWith(
        "apprise.urls",
        "json://gotify.example.com/notify\ndiscord://webhook"
      );
    });

    it("should reject non-string payload fields instead of crashing", async () => {
      const response = await request(app)
        .post("/api/settings/apprise")
        .send({ mode: "api", apiUrl: { malicious: true }, key: "config-key" });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/invalid request payload/i);
    });

    it("should test the configured transport", async () => {
      const response = await request(app).post("/api/settings/apprise/test");

      expect(response.status).toBe(200);
      expect(appriseClient.test).toHaveBeenCalledTimes(1);
    });

    it("should surface transport errors from the test endpoint", async () => {
      vi.mocked(appriseClient.test).mockResolvedValueOnce({
        success: false,
        error: "CLI timed out",
      });

      const response = await request(app).post("/api/settings/apprise/test");

      expect(response.status).toBe(502);
      expect(response.body.error).toBe("CLI timed out");
    });
  });

  // ─── Security scan settings ───
  describe("Security scan settings", () => {
    const securityScanState: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const key of Object.keys(securityScanState)) delete securityScanState[key];
      vi.mocked(storage.getSystemConfig).mockImplementation(
        async (key: string) => securityScanState[key]
      );
      vi.mocked(storage.setSystemConfig).mockImplementation(async (key: string, value: string) => {
        securityScanState[key] = value;
      });
      netTestState.nextReply = "PONG\0";
    });

    afterEach(() => {
      vi.mocked(storage.getSystemConfig).mockReset();
      vi.mocked(storage.setSystemConfig).mockReset();
      vi.restoreAllMocks();
    });

    it("returns masked defaults when nothing is configured", async () => {
      const response = await request(app).get("/api/settings/security-scan");

      expect(response.status).toBe(200);
      expect(response.body.virusTotal).toEqual({
        enabled: false,
        apiKey: "",
        threshold: 2,
        blockUnknownHashes: false,
      });
      expect(response.body.clamav).toEqual({ enabled: false, host: "", port: 3310 });
    });

    it("masks a saved VirusTotal API key on GET", async () => {
      securityScanState["security.vt.apiKey"] = "supersecretkey123";
      const response = await request(app).get("/api/settings/security-scan");

      expect(response.status).toBe(200);
      expect(response.body.virusTotal.apiKey).toBe("********");
    });

    it("persists VirusTotal settings", async () => {
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({
          virusTotal: {
            enabled: true,
            apiKey: "abc123XYZ",
            threshold: 5,
            blockUnknownHashes: true,
          },
        });

      expect(response.status).toBe(200);
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.vt.enabled", "true");
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.vt.apiKey", "abc123XYZ");
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.vt.threshold", "5");
      expect(storage.setSystemConfig).toHaveBeenCalledWith(
        "security.vt.blockUnknownHashes",
        "true"
      );
    });

    it("does not overwrite the API key when the masked placeholder is submitted", async () => {
      securityScanState["security.vt.apiKey"] = "existing-key";
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({ virusTotal: { apiKey: "********" } });

      expect(response.status).toBe(200);
      expect(storage.setSystemConfig).not.toHaveBeenCalledWith(
        "security.vt.apiKey",
        expect.anything()
      );
      expect(securityScanState["security.vt.apiKey"]).toBe("existing-key");
    });

    it("rejects a malformed VirusTotal API key", async () => {
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({ virusTotal: { apiKey: "not valid!!" } });

      expect(response.status).toBe(400);
    });

    it("rejects a negative threshold", async () => {
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({ virusTotal: { threshold: -1 } });

      expect(response.status).toBe(400);
    });

    it("persists ClamAV settings", async () => {
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({ clamav: { enabled: true, host: "clamav", port: 3310 } });

      expect(response.status).toBe(200);
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.clamav.enabled", "true");
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.clamav.host", "clamav");
      expect(storage.setSystemConfig).toHaveBeenCalledWith("security.clamav.port", "3310");
    });

    it("rejects an out-of-range ClamAV port", async () => {
      const response = await request(app)
        .post("/api/settings/security-scan")
        .send({ clamav: { port: 99999 } });

      expect(response.status).toBe(400);
    });

    it("tests the VirusTotal API key successfully", async () => {
      securityScanState["security.vt.apiKey"] = "valid-key";
      vi.spyOn(ssrfModule, "safeFetch").mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ data: { attributes: { last_analysis_stats: { malicious: 0 } } } }),
      } as never);

      const response = await request(app)
        .post("/api/settings/security-scan/test")
        .send({ provider: "virustotal" });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      // Confirms the fix for the API-key-in-URL finding: the key must never
      // appear in the request path, only in the x-apikey header.
      expect(ssrfModule.safeFetch).toHaveBeenCalledWith(
        expect.not.stringContaining("valid-key"),
        expect.objectContaining({ headers: { "x-apikey": "valid-key" } })
      );
      // VirusTotal answers 400 to a malformed hash, so the EICAR lookup must be
      // a full 64-character SHA-256.
      const [url] = vi.mocked(ssrfModule.safeFetch).mock.calls.at(-1) as [string];
      expect(url).toMatch(/\/files\/[0-9a-f]{64}$/);
    });

    it("reports an invalid VirusTotal API key", async () => {
      securityScanState["security.vt.apiKey"] = "bad-key";
      vi.spyOn(ssrfModule, "safeFetch").mockResolvedValue({ ok: false, status: 401 } as never);

      const response = await request(app)
        .post("/api/settings/security-scan/test")
        .send({ provider: "virustotal" });

      expect(response.status).toBe(502);
    });

    it("tests ClamAV connectivity successfully", async () => {
      securityScanState["security.clamav.host"] = "clamav";
      netTestState.nextReply = "PONG\0";
      vi.spyOn(ssrfModule, "resolveSafeAddress").mockResolvedValue({
        address: "10.0.0.5",
        family: 4,
      });

      const response = await request(app)
        .post("/api/settings/security-scan/test")
        .send({ provider: "clamav" });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it("reports a failed ClamAV ping", async () => {
      securityScanState["security.clamav.host"] = "clamav";
      netTestState.nextReply = "";
      vi.spyOn(ssrfModule, "resolveSafeAddress").mockResolvedValue({
        address: "10.0.0.5",
        family: 4,
      });

      const response = await request(app)
        .post("/api/settings/security-scan/test")
        .send({ provider: "clamav" });

      expect(response.status).toBe(502);
    });

    it.each([
      ["virustotal", "no VirusTotal API key configured"],
      ["clamav", "no ClamAV host configured"],
      ["bogus", "an unknown provider"],
    ])("rejects a test request with %s (%s)", async (provider) => {
      const response = await request(app)
        .post("/api/settings/security-scan/test")
        .send({ provider });

      expect(response.status).toBe(400);
    });
  });

  describe("root folder routes", () => {
    it("rejects a non-UUID :id on PATCH, DELETE, and health-check", async () => {
      const patchRes = await request(app)
        .patch("/api/root-folders/not-a-uuid")
        .send({ enabled: false });
      const deleteRes = await request(app).delete("/api/root-folders/not-a-uuid");
      const healthRes = await request(app).post("/api/root-folders/not-a-uuid/health-check");

      expect(patchRes.status).toBe(400);
      expect(deleteRes.status).toBe(400);
      expect(healthRes.status).toBe(400);
      expect(storage.updateRootFolder).not.toHaveBeenCalled();
      expect(storage.removeRootFolder).not.toHaveBeenCalled();
      expect(storage.getRootFolder).not.toHaveBeenCalled();
    });

    it("canonicalizes the path before checking uniqueness on create", async () => {
      vi.mocked(storage.getRootFolderByPath).mockResolvedValue(undefined);
      vi.mocked(storage.addRootFolder).mockResolvedValue(makeRootFolder({ path: "/mnt/games" }));
      vi.mocked(storage.updateRootFolderHealth).mockResolvedValue(
        makeRootFolder({ path: "/mnt/games" })
      );

      await request(app).post("/api/root-folders").send({ path: "/mnt/other/../games/." });

      expect(storage.getRootFolderByPath).toHaveBeenCalledWith(path.resolve("/mnt/games"));
      expect(storage.addRootFolder).toHaveBeenCalledWith(
        expect.objectContaining({ path: path.resolve("/mnt/games") })
      );
    });

    it("canonicalizes the path before checking uniqueness on update", async () => {
      const folderId = "123e4567-e89b-12d3-a456-426614174000";
      vi.mocked(storage.getRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));
      vi.mocked(storage.getRootFolderByPath).mockResolvedValue(undefined);
      vi.mocked(storage.updateRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));
      vi.mocked(storage.updateRootFolderHealth).mockResolvedValue(makeRootFolder({ id: folderId }));

      await request(app)
        .patch(`/api/root-folders/${folderId}`)
        .send({ path: "/mnt/other/../games/." });

      expect(storage.getRootFolderByPath).toHaveBeenCalledWith(path.resolve("/mnt/games"));
      expect(storage.updateRootFolder).toHaveBeenCalledWith(
        folderId,
        expect.objectContaining({ path: path.resolve("/mnt/games") })
      );
    });

    describe("automatic scan", () => {
      const folderId = "123e4567-e89b-12d3-a456-426614174000";

      it("scans a newly added enabled folder", async () => {
        vi.mocked(storage.getRootFolderByPath).mockResolvedValue(undefined);
        vi.mocked(storage.addRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));
        vi.mocked(storage.updateRootFolderHealth).mockResolvedValue(
          makeRootFolder({ id: folderId })
        );

        const res = await request(app).post("/api/root-folders").send({ path: "/mnt/games" });

        expect(res.status).toBe(201);
        expect(rescanRootFolderById).toHaveBeenCalledWith(folderId, expect.any(String));
      });

      it("does not scan a folder added disabled", async () => {
        vi.mocked(storage.getRootFolderByPath).mockResolvedValue(undefined);
        vi.mocked(storage.addRootFolder).mockResolvedValue(
          makeRootFolder({ id: folderId, enabled: false })
        );
        vi.mocked(storage.updateRootFolderHealth).mockResolvedValue(
          makeRootFolder({ id: folderId, enabled: false })
        );

        await request(app).post("/api/root-folders").send({ path: "/mnt/games", enabled: false });

        expect(rescanRootFolderById).not.toHaveBeenCalled();
      });

      it("scans a folder when it is switched on", async () => {
        vi.mocked(storage.getRootFolder).mockResolvedValue(
          makeRootFolder({ id: folderId, enabled: false })
        );
        vi.mocked(storage.updateRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));

        const res = await request(app)
          .patch(`/api/root-folders/${folderId}`)
          .send({ enabled: true });

        expect(res.status).toBe(200);
        expect(rescanRootFolderById).toHaveBeenCalledWith(folderId, expect.any(String));
      });

      it("does not rescan when an unrelated setting changes", async () => {
        vi.mocked(storage.getRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));
        vi.mocked(storage.updateRootFolder).mockResolvedValue(
          makeRootFolder({ id: folderId, allowDelete: true })
        );

        await request(app).patch(`/api/root-folders/${folderId}`).send({ allowDelete: true });

        expect(rescanRootFolderById).not.toHaveBeenCalled();
      });

      it("rescans an enabled folder whose path changed", async () => {
        vi.mocked(storage.getRootFolder).mockResolvedValue(makeRootFolder({ id: folderId }));
        vi.mocked(storage.getRootFolderByPath).mockResolvedValue(undefined);
        vi.mocked(storage.updateRootFolder).mockResolvedValue(
          makeRootFolder({ id: folderId, path: "/mnt/games" })
        );
        vi.mocked(storage.updateRootFolderHealth).mockResolvedValue(
          makeRootFolder({ id: folderId, path: "/mnt/games" })
        );

        await request(app).patch(`/api/root-folders/${folderId}`).send({ path: "/mnt/games" });

        expect(rescanRootFolderById).toHaveBeenCalledWith(folderId, expect.any(String));
      });

      it("returns 404 without scanning when the folder does not exist", async () => {
        vi.mocked(storage.getRootFolder).mockResolvedValue(undefined);

        const res = await request(app)
          .patch(`/api/root-folders/${folderId}`)
          .send({ enabled: true });

        expect(res.status).toBe(404);
        expect(storage.updateRootFolder).not.toHaveBeenCalled();
        expect(rescanRootFolderById).not.toHaveBeenCalled();
      });
    });
  });

  describe("library rescan schedule", () => {
    it("GET reports the interval, 0 when unset", async () => {
      vi.mocked(storage.getSystemConfig).mockResolvedValue(undefined);
      const off = await request(app).get("/api/library/scan/schedule");
      expect(off.status).toBe(200);
      expect(off.body).toEqual({ intervalMinutes: 0 });

      vi.mocked(storage.getSystemConfig).mockResolvedValue("360");
      const on = await request(app).get("/api/library/scan/schedule");
      expect(on.body).toEqual({ intervalMinutes: 360 });
    });

    it("PUT saves an allowed interval", async () => {
      const response = await request(app)
        .put("/api/library/scan/schedule")
        .send({ intervalMinutes: 1440 });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ intervalMinutes: 1440 });
      expect(storage.setSystemConfig).toHaveBeenCalledWith(
        "library_rescan_interval_minutes",
        "1440"
      );
    });

    it("PUT rejects an interval that is not offered", async () => {
      const response = await request(app)
        .put("/api/library/scan/schedule")
        .send({ intervalMinutes: 5 });
      expect(response.status).toBe(400);
    });
  });

  describe("POST /api/library/scan/unmatched/search", () => {
    const validBody = { rootFolderId: "rf-1", folderName: "Some Game", query: "Real Name" };

    it("returns the new candidates for the typed name", async () => {
      const candidates = [{ igdbId: 7, name: "Real Name", releaseYear: 2020 }];
      vi.mocked(searchUnmatchedFolder).mockResolvedValue(candidates);

      const response = await request(app)
        .post("/api/library/scan/unmatched/search")
        .send(validBody);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(candidates);
      expect(searchUnmatchedFolder).toHaveBeenCalledWith("rf-1", "Some Game", "Real Name");
    });

    it("rejects an empty search", async () => {
      const response = await request(app)
        .post("/api/library/scan/unmatched/search")
        .send({ ...validBody, query: "   " });

      expect(response.status).toBe(400);
    });

    it("rejects a search query that is not a string", async () => {
      const response = await request(app)
        .post("/api/library/scan/unmatched/search")
        .send({ ...validBody, query: { $gt: "" } });

      expect(response.status).toBe(400);
      expect(searchUnmatchedFolder).not.toHaveBeenCalled();
    });

    it("returns 404 when the folder is no longer awaiting review", async () => {
      vi.mocked(searchUnmatchedFolder).mockRejectedValue(
        new Error("No matching unmatched entry for this root folder")
      );

      const response = await request(app)
        .post("/api/library/scan/unmatched/search")
        .send(validBody);

      expect(response.status).toBe(404);
    });

    it("returns 500 without internals when IGDB fails", async () => {
      vi.mocked(searchUnmatchedFolder).mockRejectedValue(new Error("socket hang up"));

      const response = await request(app)
        .post("/api/library/scan/unmatched/search")
        .send(validBody);

      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: "IGDB search failed" });
    });
  });

  describe("ignored scan folders", () => {
    it("POST /unmatched/ignore ignores a queued folder", async () => {
      vi.mocked(ignoreUnmatchedFolder).mockResolvedValue(undefined);
      const response = await request(app)
        .post("/api/library/scan/unmatched/ignore")
        .send({ rootFolderId: "rf-1", folderName: "Proton 9.0" });
      expect(response.status).toBe(200);
      expect(ignoreUnmatchedFolder).toHaveBeenCalledWith("rf-1", "Proton 9.0");
    });

    it("POST /unmatched/ignore returns 404 for a folder not awaiting review", async () => {
      vi.mocked(ignoreUnmatchedFolder).mockRejectedValue(
        new Error("No matching unmatched entry for this root folder")
      );
      const response = await request(app)
        .post("/api/library/scan/unmatched/ignore")
        .send({ rootFolderId: "rf-1", folderName: "Gone" });
      expect(response.status).toBe(404);
    });

    it("POST /unmatched/ignore rejects a missing folderName", async () => {
      const response = await request(app)
        .post("/api/library/scan/unmatched/ignore")
        .send({ rootFolderId: "rf-1" });
      expect(response.status).toBe(400);
    });

    it("GET /ignored lists the ignored folders", async () => {
      vi.mocked(storage.getIgnoredScanFolders).mockResolvedValue([
        { id: "ig-1", rootFolderId: "rf-1", folderName: "Proton 9.0", createdAt: new Date() },
      ]);
      const response = await request(app).get("/api/library/scan/ignored");
      expect(response.status).toBe(200);
      expect(response.body).toHaveLength(1);
    });

    it("DELETE /ignored/:id restores a folder and 404s on an unknown id", async () => {
      vi.mocked(storage.removeIgnoredScanFolder).mockResolvedValueOnce({
        id: "ig-1",
        rootFolderId: "rf-1",
        folderName: "Proton 9.0",
        createdAt: new Date(),
      });
      expect((await request(app).delete("/api/library/scan/ignored/ig-1")).status).toBe(200);

      vi.mocked(storage.removeIgnoredScanFolder).mockResolvedValueOnce(undefined);
      expect((await request(app).delete("/api/library/scan/ignored/nope")).status).toBe(404);
    });
  });

  describe("POST /api/library/scan/unmatched/match", () => {
    const validBody = { rootFolderId: "rf-1", folderName: "Some Game", igdbId: 42 };

    it("returns 404 when matchUnmatchedFolder reports the root folder is gone", async () => {
      vi.mocked(matchUnmatchedFolder).mockRejectedValue(new Error("Root folder not found"));

      const response = await request(app).post("/api/library/scan/unmatched/match").send(validBody);

      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "Root folder not found" });
    });

    it("returns 404 when matchUnmatchedFolder reports the unmatched entry is gone", async () => {
      vi.mocked(matchUnmatchedFolder).mockRejectedValue(
        new Error("No matching unmatched entry for this root folder")
      );

      const response = await request(app).post("/api/library/scan/unmatched/match").send(validBody);

      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "No matching unmatched entry for this root folder" });
    });

    it("returns 500 for any other matchUnmatchedFolder failure", async () => {
      vi.mocked(matchUnmatchedFolder).mockRejectedValue(
        new Error("Selected IGDB game not found in top candidates")
      );

      const response = await request(app).post("/api/library/scan/unmatched/match").send(validBody);

      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: "Selected IGDB game not found in top candidates" });
    });
  });
});

describe("QUESTARR_BASE_PATH subdirectory mounting", () => {
  afterEach(() => {
    mockConfig.server.basePath = "";
  });

  it("serves the app under the configured base path", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    const response = await request(httpServer).get("/Questarr/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("returns a JSON 404 for unknown API paths under the base path", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    const response = await request(httpServer).get("/Questarr/api/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Not found" });
  });

  it("keeps /api/health reachable unprefixed for container healthchecks", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    const response = await request(httpServer).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("redirects the unprefixed root to the base path", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    const response = await request(httpServer).get("/").redirects(0);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe("/Questarr/");
  });

  it("does not serve API routes unprefixed when a base path is configured", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    const response = await request(httpServer).post("/api/settings/apprise/test").send();
    expect(response.status).toBe(404);
  });

  // Regression test for #925: IGDB search 404'd under a configured base path
  // because a client call site bypassed the shared apiFetch()/withBasePath()
  // wrapper. The server-side mounting below was never the problem -- it wraps
  // every route registered on `app`, IGDB search included -- but nothing
  // previously asserted that explicitly for this endpoint.
  it("serves /api/igdb/search under the configured base path", async () => {
    mockConfig.server.basePath = "/Questarr";

    const prefixedApp = express();
    prefixedApp.use(express.json());
    const httpServer = await registerRoutes(prefixedApp);

    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "Zelda" },
    ] as unknown as IGDBGame[]);

    const prefixed = await request(httpServer).get("/Questarr/api/igdb/search?q=Zelda");
    expect(prefixed.status).toBe(200);

    const unprefixed = await request(httpServer).get("/api/igdb/search?q=Zelda");
    expect(unprefixed.status).toBe(404);
  });
});

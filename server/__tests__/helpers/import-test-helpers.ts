import express from "express";
import type { Router } from "express";
import type { Game, ImportConfig } from "../../../shared/schema.js";

export function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "g1",
    title: "Test Game",
    status: "wanted",
    userId: "u1",
    igdbId: null,
    steamAppId: null,
    summary: null,
    coverUrl: null,
    releaseDate: null,
    rating: null,
    platforms: [],
    targetPlatformId: null,
    targetPlatformName: null,
    genres: null,
    themes: null,
    publishers: null,
    developers: null,
    screenshots: null,
    videos: null,
    gameModes: null,
    ageRatings: null,
    hidden: false,
    isAdultContent: false,
    isAgeRestricted: false,
    libraryPath: null,
    installedVersion: null,
    installedVersionSource: null,
    protonTier: null,
    deckStatus: null,
    linuxCompatCheckedAt: null,
    systemRequirements: null,
    requirementsCheckedAt: null,
    finishBy: null,
    upgradePolicy: null,
    statusSyncSource: null,
    originalReleaseDate: null,
    releaseStatus: null,
    addedAt: null,
    completedAt: null,
    source: null,
    igdbWebsites: null,
    expansions: null,
    aggregatedRating: null,
    timeToBeatHastily: null,
    timeToBeatNormally: null,
    timeToBeatCompletely: null,
    earlyAccess: false,
    userRating: null,
    searchResultsAvailable: false,
    searchResultsAvailableAt: null,
    updateSearchResultsAvailable: false,
    packsSearchResultsAvailable: false,
    ...overrides,
  };
}

export function makeImportConfig(overrides: Partial<ImportConfig> = {}): ImportConfig {
  return {
    enablePostProcessing: true,
    autoUnpack: false,
    renamePattern: "{Platform}/{Title}",
    overwriteExisting: false,
    transferMode: "move",
    importPlatformIds: [],
    ignoredExtensions: [],
    minFileSize: 0,
    libraryRoot: "/data",
    autoDeleteAfterImport: false,
    sortExtras: false,
    upgradeReplaceMode: "off",
    folderForSingleFiles: false,
    addonSubfolders: false,
    hardlinkOnly: false,
    ...overrides,
  };
}

export function createImportTestApp(router: Router, withUser = true) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (withUser) {
      (req as { user?: unknown }).user = { id: "user-1" };
    }
    next();
  });
  app.use("/api/imports", router);
  return app;
}

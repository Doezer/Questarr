import { getGogOwnedGames } from "./gog-library.js";
import { GogAuthError } from "./gog.js";
import { importGogLibraryBatch, gogLibraryImporting } from "./gog-library-import.js";
import { createLibraryJobs, librarySelectionSchema } from "./library-import-jobs.js";

const jobs = createLibraryJobs({
  keyPrefix: "gog",
  idKey: "gogProductId",
  importing: gogLibraryImporting,
  getOwned: getGogOwnedGames,
  importBatch: importGogLibraryBatch,
  removedMessage: "Your GOG account was removed. Sign in again.",
  interruptedMessage:
    "Import interrupted. Check your GOG sign-in and IGDB connection, then retry unfinished games.",
  isShownError: (error) => error instanceof GogAuthError,
});

export const gogLibrarySelectionSchema = librarySelectionSchema("productIds");
export { LibraryBusyError as GogLibraryBusyError } from "./library-import-jobs.js";
export const getResolvedGogGames = jobs.getResolved;
export const getGogLibraryJob = jobs.getJob;
export const startGogLibraryJob = jobs.startJob;
export const retryGogLibraryJob = jobs.retryJob;
export const resumeGogLibraryImports = jobs.resumeImports;

import { RommError } from "./romm.js";
import {
  getRommOwnedGames,
  importRommLibraryBatch,
  rommAccountKey,
  rommLibraryImporting,
} from "./romm-library-import.js";
import { createLibraryJobs, librarySelectionSchema } from "./library-import-jobs.js";

const jobs = createLibraryJobs({
  keyPrefix: "romm",
  idKey: "rommGameId",
  importing: rommLibraryImporting,
  getOwned: getRommOwnedGames,
  accountKey: () => rommAccountKey(),
  importBatch: importRommLibraryBatch,
  removedMessage: "RomM is no longer connected. Enable it in Settings → Import → RomM.",
  accountChangedMessage: "The RomM connection changed. Start a new import.",
  interruptedMessage:
    "Import interrupted. Check your RomM connection and IGDB configuration, then retry unfinished games.",
  isShownError: (error) => error instanceof RommError,
});

export const rommLibrarySelectionSchema = librarySelectionSchema("rommGameIds");
export { LibraryBusyError as RommLibraryBusyError } from "./library-import-jobs.js";
export const getResolvedRommGames = jobs.getResolved;
export const getRommLibraryJob = jobs.getJob;
export const startRommLibraryJob = jobs.startJob;
export const retryRommLibraryJob = jobs.retryJob;
export const resumeRommLibraryImports = jobs.resumeImports;

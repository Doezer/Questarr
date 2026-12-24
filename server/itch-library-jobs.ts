import { getItchApiKey, getItchOwnedGames } from "./itch.js";
import { importItchLibraryBatch, itchLibraryImporting } from "./itch-library-import.js";
import { createLibraryJobs, librarySelectionSchema } from "./library-import-jobs.js";

const jobs = createLibraryJobs({
  keyPrefix: "itch",
  idKey: "itchGameId",
  importing: itchLibraryImporting,
  async getOwned(userId) {
    const apiKey = await getItchApiKey(userId);
    return apiKey ? await getItchOwnedGames(apiKey) : null;
  },
  importBatch: importItchLibraryBatch,
  removedMessage: "Your itch.io API key was removed. Save it again.",
  accountChangedMessage: "The itch.io key changed. Start a new import.",
  interruptedMessage:
    "Import interrupted. Check your itch.io key and IGDB connection, then retry unfinished games.",
});

export const itchLibrarySelectionSchema = librarySelectionSchema("gameIds");
export { LibraryBusyError as ItchLibraryBusyError } from "./library-import-jobs.js";
export const getResolvedItchGames = jobs.getResolved;
export const getItchLibraryJob = jobs.getJob;
export const startItchLibraryJob = jobs.startJob;
export const retryItchLibraryJob = jobs.retryJob;
export const resumeItchLibraryImports = jobs.resumeImports;

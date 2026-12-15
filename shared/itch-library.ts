export type ItchImportOutcome = "added" | "duplicate" | "not_found" | "failed";

export interface ItchOwnedGame {
  itchGameId: number;
  title: string;
  /** Year the game was published on itch.io, when the page says so. */
  year?: number;
}

/** An owned game in the preview, flagged when its IGDB game is already in the library. */
export interface ItchPreviewGame extends ItchOwnedGame {
  alreadyTracked: boolean;
}

export interface ItchImportResult {
  itchGameId: number;
  title: string;
  outcome: ItchImportOutcome;
}

/** A result of the server-side batch, with the IGDB game an imported or duplicate game resolved to. */
export interface ItchBatchResult extends ItchImportResult {
  igdbId?: number;
}

export interface ItchStatus {
  configured: boolean;
}

export interface ItchLibraryJobView {
  id: string;
  state: "queued" | "running" | "completed" | "failed";
  total: number;
  processed: number;
  added: number;
  duplicates: number;
  skipped: number;
  failed: number;
  canRetry: boolean;
  completedIds: number[];
  recentResults: ItchImportResult[];
  message?: string;
}

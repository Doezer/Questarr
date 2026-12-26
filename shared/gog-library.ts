export type GogImportOutcome = "added" | "duplicate" | "not_found" | "failed";

export interface GogOwnedGame {
  /** GOG product id. */
  gogProductId: number;
  title: string;
}

/** An owned game in the preview, flagged when it is already in the library. */
export interface GogPreviewGame extends GogOwnedGame {
  alreadyTracked: boolean;
}

export interface GogImportResult {
  gogProductId: number;
  title: string;
  outcome: GogImportOutcome;
}

/** A result of the server-side batch, with the IGDB game an imported or duplicate game resolved to. */
export interface GogBatchResult extends GogImportResult {
  igdbId?: number;
}

export interface GogLibraryJobView {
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
  recentResults: GogImportResult[];
  message?: string;
}

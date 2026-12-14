export type ItchImportOutcome = "added" | "duplicate" | "not_found" | "failed";

export interface ItchOwnedGame {
  itchGameId: number;
  title: string;
  /** Year the game was published on itch.io, when the page says so. */
  year?: number;
}

export interface ItchImportResult {
  itchGameId: number;
  title: string;
  outcome: ItchImportOutcome;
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

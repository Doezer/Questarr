export type RommImportOutcome = "added" | "duplicate" | "not_found" | "failed";

/** One RomM game: every ROM RomM holds for one IGDB game (regions, revisions, platforms). */
export interface RommOwnedGame {
  /** IGDB id RomM resolved the ROMs to; it identifies the game in previews and jobs. */
  rommGameId: number;
  title: string;
  /** Number of ROMs grouped into this game. */
  romCount: number;
  /** Display names of the RomM platforms the ROMs belong to. */
  platforms: string[];
}

/** An owned game in the preview, flagged when it is already in the library. */
export interface RommPreviewGame extends RommOwnedGame {
  alreadyTracked: boolean;
}

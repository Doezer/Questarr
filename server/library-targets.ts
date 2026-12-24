import { requestRommScanAfterImport } from "./romm.js";
import { requestRetromScanAfterImport } from "./retrom.js";
import { requestGaseousScanAfterImport } from "./gaseous.js";
import { requestGameVaultSyncAfterImport, type ImportedGame } from "./gamevault.js";
import { requestLanCommanderUploadAfterImport } from "./lancommander.js";

/**
 * Library targets are the external managers (RomM, Retrom, Gaseous, GameVault, ...) that read the folder Questarr
 * imports into. After files were placed, each enabled target is told to pick them up.
 * Every notifier is detached and swallows its own errors: a target outage never fails an import.
 */
const SCAN_NOTIFIERS: ReadonlyArray<(game?: ImportedGame) => void> = [
  requestRommScanAfterImport,
  requestRetromScanAfterImport,
  requestGaseousScanAfterImport,
  requestGameVaultSyncAfterImport,
  requestLanCommanderUploadAfterImport,
];

/**
 * `game` describes what was just imported; targets that place their own files (GameVault) need it,
 * the folder-watching ones ignore it.
 */
export function requestLibraryTargetScans(game?: ImportedGame): void {
  for (const notify of SCAN_NOTIFIERS) notify(game);
}

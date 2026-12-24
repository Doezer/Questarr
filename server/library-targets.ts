import { requestRommScanAfterImport } from "./romm.js";
import { requestRetromScanAfterImport } from "./retrom.js";

/**
 * Library targets are the external managers (RomM, Retrom, ...) that read the folder Questarr
 * imports into. After files were placed, each enabled target is told to pick them up.
 * Every notifier is detached and swallows its own errors: a target outage never fails an import.
 */
const SCAN_NOTIFIERS: ReadonlyArray<() => void> = [
  requestRommScanAfterImport,
  requestRetromScanAfterImport,
];

export function requestLibraryTargetScans(): void {
  for (const notify of SCAN_NOTIFIERS) notify();
}

/**
 * Dependency-free shutdown flag, shared by the task scheduler and the routes that start
 * work (manual task runs, manual backups) so they can refuse it once shutdown has begun.
 */
let shuttingDown = false;

export function markShuttingDown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** Test helper: clear the flag. */
export function resetShuttingDown(): void {
  shuttingDown = false;
}

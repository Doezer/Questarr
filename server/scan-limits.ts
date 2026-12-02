/**
 * Budgets for the recursive Scan Disk walk (`GET /api/games/:gameId/files`).
 *
 * A very large library tree can exhaust filesystem I/O and memory if walked
 * without limits, so the traversal stops once either budget is exceeded and
 * reports the result as truncated (see issue #944).
 */

const DEFAULT_MAX_FILES = 5000;
const DEFAULT_TIME_BUDGET_MS = 5000;

/**
 * Current budgets. `maxFiles` is the number of files a single scan returns before truncating;
 * `timeBudgetMs` is the wall-clock budget (in ms) for one traversal. Read the properties at use
 * time so overrides apply.
 */
export const scanBudgets = {
  maxFiles: DEFAULT_MAX_FILES,
  timeBudgetMs: DEFAULT_TIME_BUDGET_MS,
};

/**
 * Override the budgets. Intended for tests that need to trip the caps
 * without creating thousands of files or waiting for real timers.
 */
export function setScanBudgets(overrides: { maxFiles?: number; timeBudgetMs?: number }): void {
  if (overrides.maxFiles !== undefined) scanBudgets.maxFiles = overrides.maxFiles;
  if (overrides.timeBudgetMs !== undefined) scanBudgets.timeBudgetMs = overrides.timeBudgetMs;
}

/** Restore the production budgets (call from test teardown). */
export function resetScanBudgets(): void {
  scanBudgets.maxFiles = DEFAULT_MAX_FILES;
  scanBudgets.timeBudgetMs = DEFAULT_TIME_BUDGET_MS;
}

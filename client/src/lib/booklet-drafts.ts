/**
 * Booklet notes that hit a save conflict, kept per game for as long as the page stays open so that
 * closing the booklet cannot lose them. Notes belong to the signed-in user, so this is emptied
 * whenever the session ends (see `clearBookletDrafts` in `auth.tsx`).
 */
const conflictedDrafts = new Map<string, string>();

export function getConflictedDraft(gameId: string): string | undefined {
  return conflictedDrafts.get(gameId);
}

export function setConflictedDraft(gameId: string, draft: string): void {
  conflictedDrafts.set(gameId, draft);
}

export function deleteConflictedDraft(gameId: string): void {
  conflictedDrafts.delete(gameId);
}

/** Forget every remembered draft: on sign-out, and between tests. */
export function clearBookletDrafts(): void {
  conflictedDrafts.clear();
}

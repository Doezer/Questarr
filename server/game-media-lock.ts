/**
 * Serialises work on a game's media directory (journal screenshots and manuals). An upload that
 * was admitted before a game deletion started must not recreate the directory after the deletion
 * has cleaned it, so uploads and deletions of the same game run one at a time.
 */
const tails = new Map<string, Promise<unknown>>();

export async function withGameMediaLock<T>(gameId: string, task: () => Promise<T>): Promise<T> {
  const previous = tails.get(gameId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => undefined);
  tails.set(gameId, tail);
  try {
    return await run;
  } finally {
    if (tails.get(gameId) === tail) tails.delete(gameId);
  }
}

/**
 * Library imports of different stores read the library, check for duplicates and insert. Run one
 * at a time per user so two stores importing the same game cannot both pass the duplicate check.
 */
const tails = new Map<string, Promise<unknown>>();

export function withLibraryWriteLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const result = (tails.get(userId) ?? Promise.resolve()).then(task, task);
  const tail = result.catch(() => undefined);
  tails.set(userId, tail);
  void tail.then(() => {
    if (tails.get(userId) === tail) tails.delete(userId);
  });
  return result;
}

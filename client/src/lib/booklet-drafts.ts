export type NoteStatus = "saved" | "saving" | "error" | "conflict";

/** Note state shared by every visit to the notes page, and by every opening of the booklet. */
export interface NotesStore {
  /** Last text the server confirmed, once a save has succeeded. */
  confirmed: string | undefined;
  /** Text typed but not confirmed saved. */
  unsaved: string | null;
  /** What the notes field currently holds. */
  latest: string | undefined;
  /** Saves run through this chain, so an older request can never land after a newer one. */
  queue: Promise<void>;
  /** Status setter of the notes page that is on screen now, if any. */
  setStatus: ((status: NoteStatus) => void) | undefined;
  /** A save failed, so the server may or may not hold the confirmed text. */
  uncertain: boolean;
  /** Saves queued or running. */
  pending: number;
  /**
   * What the booklet held when this store first loaded it: the text and version that unsaved
   * edits are measured against. Kept for the store's lifetime, so reopening the booklet while a
   * draft is unresolved never moves the draft onto a newer version it was not written against.
   */
  base: { notes: string; revision: number | null } | undefined;
  /** Version of the note the server holds, as last seen; undefined until a save has returned. */
  revision: number | null | undefined;
  /** Another tab changed the note after this one loaded it; saving stops until the user picks. */
  conflict: { notes: string; revision: number | null } | null;
  /** The session this store belonged to has ended; nothing may be sent or remembered any more. */
  ended: boolean;
}

function createNotesStore(): NotesStore {
  return {
    confirmed: undefined,
    unsaved: null,
    latest: undefined,
    base: undefined,
    setStatus: undefined,
    uncertain: false,
    pending: 0,
    revision: undefined,
    conflict: null,
    ended: false,
    queue: Promise.resolve(),
  };
}

/**
 * One store per game, kept outside the viewer: closing the booklet unmounts it, but a save may
 * still be in flight and may still come back refused. A store that holds work (a save in flight,
 * unsaved text or an open conflict) is reused when the booklet is opened again, so that work is
 * never lost; otherwise a fresh store starts from what the server sends. Notes belong to the
 * signed-in user, so everything is dropped when the session ends (`clearBookletDrafts`, called
 * from `auth.tsx`). Stores are also marked `ended`, so a save still queued is never sent under
 * the next session, and a request that finishes after that only touches a store nobody can reach.
 */
const stores = new Map<string, NotesStore>();

export function acquireNotesStore(gameId: string): NotesStore {
  const existing = stores.get(gameId);
  if (existing && (existing.pending > 0 || existing.unsaved !== null || existing.conflict)) {
    return existing;
  }
  const fresh = createNotesStore();
  stores.set(gameId, fresh);
  return fresh;
}

/** Forget every remembered note: on sign-out, and between tests. */
export function clearBookletDrafts(): void {
  for (const store of stores.values()) store.ended = true;
  stores.clear();
}

const saveHolds = new Set<Promise<void>>();

/**
 * Pause every queued note save, for the moment a sign-in is changing which account the browser
 * speaks for: a save that ran now could reach the server under the new session. The returned
 * function lets them continue, after `clearBookletDrafts` has retired the old account's notes.
 * Holds can overlap (a second sign-in while the first is running); saves wait for all of them.
 */
export function holdBookletSaves(): () => void {
  let release = () => {};
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  saveHolds.add(mine);
  return () => {
    saveHolds.delete(mine);
    release();
  };
}

/** Resolves once no hold is in place. */
export async function bookletSavesReleased(): Promise<void> {
  while (saveHolds.size > 0) await Promise.all([...saveHolds]);
}

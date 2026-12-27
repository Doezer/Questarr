import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookViewer, type BookPageBox } from "@/components/BookViewer";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import { MAX_GAME_NOTE_LENGTH } from "@shared/schema";

export interface BookletData {
  title: string;
  coverUrl: string | null;
  storyline: string | null;
  summary: string | null;
  screenshots: string[];
  notes: string;
  /** Version of the stored note (ms), null while there is none. Sent back to detect conflicts. */
  notesRevision?: number | null;
}

type BookletPage =
  | { kind: "cover" }
  | { kind: "contents" }
  | { kind: "story" }
  | { kind: "screenshots"; urls: string[]; first: number }
  | { kind: "notes" };

const SCREENSHOTS_PER_PAGE = 2;

/** The pages of a booklet, in reading order. A section without data gets no page. */
export function buildBookletPages(data: BookletData): BookletPage[] {
  const pages: BookletPage[] = [{ kind: "cover" }];
  if (data.storyline || data.summary) pages.push({ kind: "story" });
  for (let i = 0; i < data.screenshots.length; i += SCREENSHOTS_PER_PAGE) {
    pages.push({
      kind: "screenshots",
      urls: data.screenshots.slice(i, i + SCREENSHOTS_PER_PAGE),
      first: i + 1,
    });
  }
  pages.push({ kind: "notes" });
  // A table of contents only helps once there is something to look up.
  if (pages.length >= 4) pages.splice(1, 0, { kind: "contents" });
  return pages;
}

const SECTION_NAMES: Record<BookletPage["kind"], string> = {
  cover: "Cover",
  contents: "Contents",
  story: "The story",
  screenshots: "Screenshots",
  notes: "Player notes",
};

/** The paper every page is printed on: 3:4, as wide as allowed but never taller than the stage. */
function PageSheet({
  box,
  label,
  children,
}: Readonly<{ box: BookPageBox; label: string; children: ReactNode }>) {
  const width = Math.floor(
    box.maxHeight ? Math.min(box.width, (box.maxHeight * 3) / 4) : box.width
  );
  return (
    <section
      aria-label={label}
      className="flex flex-col overflow-auto rounded-sm border border-border bg-card p-4 shadow-lg"
      style={{ width, height: Math.floor((width * 4) / 3) }}
    >
      {children}
    </section>
  );
}

const SAVE_DELAY_MS = 1500;

/**
 * Drafts that hit a conflict, kept per game for as long as the page is open so that closing the
 * booklet (which unmounts the viewer and its store) cannot lose them. Reopening restores the draft
 * and the "Keep mine" / "Use theirs" choice.
 */
const conflictedDrafts = new Map<string, string>();

/** For tests: forget every remembered draft. */
export function clearConflictedDrafts() {
  conflictedDrafts.clear();
}

/** Note state owned by the viewer, so it outlives the notes page while the book stays open. */
interface NotesStore {
  /** Last text the server confirmed, once a save has succeeded. */
  confirmed: string | undefined;
  /** Text typed but not confirmed saved. */
  unsaved: string | null;
  /** What the notes field currently holds, shared by every visit to the notes page. */
  latest: string | undefined;
  /** Saves run through this chain, so an older request can never land after a newer one. */
  queue: Promise<void>;
  /** Status setter of the notes page that is on screen now, if any. */
  setStatus: ((status: NoteStatus) => void) | undefined;
  /** A save failed, so the server may or may not hold the confirmed text. */
  uncertain: boolean;
  /** Saves queued or running. */
  pending: number;
  /** Version of the note the server holds, as last seen; undefined until a save has returned. */
  revision: number | null | undefined;
  /** Another tab changed the note after this one loaded it; saving stops until the user picks. */
  /** `notes` null: restored after reopening, the other version is the one the booklet loaded. */
  conflict: { notes: string | null; revision: number | null | undefined } | null;
}

type NoteStatus = "saved" | "saving" | "error" | "conflict";

function parseConflict(error: unknown): NotesStore["conflict"] {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const data = error.data as { notes?: unknown; revision?: unknown } | null;
  return {
    notes: typeof data?.notes === "string" ? data.notes : "",
    revision: typeof data?.revision === "number" ? data.revision : null,
  };
}

function createNotesStore(gameId: string): NotesStore {
  const draft = conflictedDrafts.get(gameId);
  return {
    confirmed: undefined,
    unsaved: draft ?? null,
    latest: draft,
    setStatus: undefined,
    // The server holds someone else's text, so the draft must be sent if the user keeps it.
    uncertain: draft !== undefined,
    pending: 0,
    revision: undefined,
    // The other tab's text is fetched again with the booklet; the choice is offered on reopening.
    conflict: draft === undefined ? null : { notes: null, revision: undefined },
    queue: Promise.resolve(),
  };
}

/**
 * The player's own notes. Saves a moment after typing stops, and when the page is left. Saves run
 * one at a time so an older request can never overwrite newer text, and text that could not be
 * saved is kept in `unsaved` (owned by the viewer) so turning back to this page restores it.
 */
function NotesPage({
  gameId,
  initial,
  initialRevision,
  store,
}: Readonly<{
  gameId: string;
  initial: string;
  initialRevision: number | null;
  store: NotesStore;
}>) {
  // What the server is known to hold: the last confirmed save, else the booklet as loaded.
  const confirmed = store.confirmed ?? initial;
  const start = store.unsaved ?? confirmed;
  const [value, setValue] = useState(start);
  const [status, setStatus] = useState<NoteStatus>(
    store.conflict
      ? "conflict"
      : store.unsaved === null
        ? "saved"
        : store.pending > 0
          ? "saving"
          : "error"
  );
  store.latest ??= start;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    store.pending += 1;
    store.queue = store.queue.then(async () => {
      const body = store.latest ?? "";
      try {
        if (store.conflict) {
          // Sending again would only be refused again; the user has to pick a version first.
          store.setStatus?.("conflict");
          return;
        }
        if (!store.uncertain && body === (store.confirmed ?? initial)) {
          // Typed and then removed again: nothing to send, and nothing left unsaved.
          if (store.latest === body) store.unsaved = null;
          store.setStatus?.(store.latest === body ? "saved" : "saving");
          return;
        }
        store.setStatus?.("saving");
        try {
          const res = await apiRequest("PUT", `/api/games/${gameId}/booklet/notes`, {
            body,
            baseRevision: store.revision === undefined ? initialRevision : store.revision,
          });
          const saved = (await res.json().catch(() => null)) as { revision?: unknown } | null;
          store.revision = typeof saved?.revision === "number" ? saved.revision : store.revision;
          store.confirmed = body;
          store.uncertain = false;
          if (store.latest === body) store.unsaved = null;
          store.setStatus?.(store.latest === body ? "saved" : "saving");
        } catch (error) {
          const conflict = parseConflict(error);
          if (conflict) {
            store.conflict = conflict;
            conflictedDrafts.set(gameId, store.latest ?? "");
            store.setStatus?.("conflict");
            if (!store.setStatus) {
              toast({
                description: "Your notes were changed in another tab and were not saved",
                variant: "destructive",
              });
            }
            return;
          }
          // The server may or may not have stored it, so a later revert must still be sent.
          store.uncertain = true;
          store.unsaved = store.latest ?? null;
          if (store.setStatus) store.setStatus("error");
          else toast({ description: "Your notes could not be saved", variant: "destructive" });
        }
      } finally {
        store.pending -= 1;
      }
    });
    return store.queue;
  }, [gameId, initial, initialRevision, store]);

  // Leaving the page (turning it, or closing the book) saves what was typed.
  useEffect(() => {
    store.setStatus = setStatus;
    return () => {
      if (store.setStatus === setStatus) store.setStatus = undefined;
      void save();
    };
  }, [save, store]);

  const onChange = (next: string) => {
    store.latest = next;
    store.unsaved = next;
    setValue(next);
    // While a conflict is open nothing is sent, so keep showing the choice instead of "Saving…".
    if (!store.conflict) setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  /** Resolve a conflict: write over the other tab's text, or take it and drop what was typed. */
  const resolveConflict = (keepMine: boolean) => {
    const theirs = store.conflict;
    if (!theirs) return;
    store.conflict = null;
    conflictedDrafts.delete(gameId);
    const theirNotes = theirs.notes ?? initial;
    store.revision = theirs.revision === undefined ? initialRevision : theirs.revision;
    if (keepMine) {
      store.uncertain = true; // the server text differs from ours, so the next save must be sent
      setStatus("saving");
      void save();
      return;
    }
    store.confirmed = theirNotes;
    store.latest = theirNotes;
    store.unsaved = null;
    store.uncertain = false;
    setValue(theirNotes);
    setStatus("saved");
  };

  const nearLimit = value.length >= MAX_GAME_NOTE_LENGTH * 0.9;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <Label htmlFor={`booklet-notes-${gameId}`} className="font-serif text-lg">
        Player notes
      </Label>
      <Textarea
        id={`booklet-notes-${gameId}`}
        value={value}
        maxLength={MAX_GAME_NOTE_LENGTH}
        spellCheck
        placeholder="Codes, tips, where you left off…"
        className="min-h-0 flex-1 resize-none"
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => void save()}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Only you can see these notes.</span>
        <output aria-live="polite" className="flex flex-wrap items-center justify-end gap-2">
          {nearLimit &&
            `${value.length.toLocaleString()} / ${MAX_GAME_NOTE_LENGTH.toLocaleString()}`}
          {status === "saved" && "Saved"}
          {status === "saving" && "Saving…"}
          {status === "error" && (
            <>
              Not saved.
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 min-w-11"
                onClick={() => void save()}
              >
                Retry
              </Button>
            </>
          )}
          {status === "conflict" && (
            <span className="flex w-full flex-col gap-2">
              Changed in another tab.
              <span className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 flex-1"
                  onClick={() => resolveConflict(true)}
                >
                  Keep mine
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 flex-1"
                  onClick={() => resolveConflict(false)}
                >
                  Use theirs
                </Button>
              </span>
            </span>
          )}
        </output>
      </div>
    </div>
  );
}

function StoryPage({ data }: Readonly<{ data: BookletData }>) {
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      <h3 className="font-serif text-lg">The story</h3>
      {data.storyline && <p className="whitespace-pre-line">{data.storyline}</p>}
      {data.summary && (
        <>
          {data.storyline && <h4 className="font-serif text-base">About</h4>}
          <p className="whitespace-pre-line">{data.summary}</p>
        </>
      )}
      <p className="text-xs text-muted-foreground">Data from IGDB</p>
    </div>
  );
}

function PageBody({
  page,
  pages,
  data,
  gameId,
  notesStore,
}: Readonly<{
  page: BookletPage;
  pages: BookletPage[];
  data: BookletData;
  gameId: string;
  notesStore: NotesStore;
}>) {
  switch (page.kind) {
    case "cover":
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          {data.coverUrl && (
            <img
              src={data.coverUrl}
              alt={`${data.title} cover`}
              className="max-h-[60%] rounded-sm shadow-md"
            />
          )}
          <h3 className="font-serif text-xl">{data.title}</h3>
          <p className="text-xs text-muted-foreground">Generated by Questarr</p>
        </div>
      );
    case "contents":
      return (
        <div className="space-y-2">
          <h3 className="font-serif text-lg">Contents</h3>
          <ol className="space-y-1 text-sm">
            {pages.map((p, i) =>
              p.kind === "cover" || p.kind === "contents" ? null : (
                <li key={`${p.kind}-${i + 1}`} className="flex justify-between gap-2">
                  <span>{SECTION_NAMES[p.kind]}</span>
                  <span className="text-muted-foreground">{i + 1}</span>
                </li>
              )
            )}
          </ol>
        </div>
      );
    case "story":
      return <StoryPage data={data} />;
    case "screenshots":
      return (
        <div className="flex flex-1 flex-col gap-3">
          <h3 className="font-serif text-lg">Screenshots</h3>
          {page.urls.map((url, i) => (
            <img
              key={url}
              src={url}
              alt={`${data.title} screenshot ${page.first + i}`}
              loading="lazy"
              className="aspect-video w-full rounded-sm object-cover"
            />
          ))}
        </div>
      );
    case "notes":
      return (
        <NotesPage
          gameId={gameId}
          initial={data.notes}
          initialRevision={data.notesRevision ?? null}
          store={notesStore}
        />
      );
  }
}

interface BookletViewerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly gameId: string;
  readonly title: string;
  readonly onCloseAutoFocus?: (event: Event) => void;
}

/** A booklet built from what Questarr knows about the game, plus the player's own notes. */
export default function BookletViewer({
  open,
  onOpenChange,
  gameId,
  title,
  onCloseAutoFocus,
}: BookletViewerProps) {
  const notesStore = useRef<NotesStore | null>(null);
  notesStore.current ??= createNotesStore(gameId);
  const store = notesStore.current;
  const query = useQuery<BookletData>({
    queryKey: [`/api/games/${gameId}/booklet`],
    enabled: open,
    // Notes are edited inside the book; a refetch must not overwrite what is being typed.
    staleTime: Infinity,
    gcTime: 0,
  });
  const data = query.data;
  const pages = useMemo(() => (data ? buildBookletPages(data) : []), [data]);

  return (
    <BookViewer
      open={open}
      onOpenChange={onOpenChange}
      title={`${title} booklet`}
      pageCount={pages.length}
      loading={query.isPending}
      error={query.isError}
      loadingText="Building your booklet…"
      errorText="Could not build the booklet."
      onRetry={() => void query.refetch()}
      resetKey={gameId}
      onCloseAutoFocus={onCloseAutoFocus}
      renderPage={(n, box) => {
        const page = pages[n - 1];
        if (!data || !page) return null;
        return (
          <PageSheet box={box} label={`Page ${n}, ${SECTION_NAMES[page.kind]}`}>
            <PageBody page={page} pages={pages} data={data} gameId={gameId} notesStore={store} />
          </PageSheet>
        );
      }}
    />
  );
}

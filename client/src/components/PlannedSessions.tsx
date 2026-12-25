import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Download, Pencil, Plus, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { ApiError, apiRequest } from "@/lib/queryClient";
import type { Game } from "@shared/schema";

/** A planned session as the API returns it (dates are ISO strings over JSON). */
export interface PlannedSessionDto {
  id: string;
  gameId: string;
  startsAt: string;
  durationMinutes: number;
  invitees: string[];
  notes: string | null;
  reminderMinutes: number | null;
}

/** Games whose IGDB modes allow playing with others (co-op, multiplayer, split screen, ...). */
export function hasMultiplayerMode(game: { gameModes?: string[] | null }): boolean {
  return (game.gameModes ?? []).some((mode) =>
    /multiplayer|co-?op|split screen|mmo|battle royale/i.test(mode)
  );
}

const REMINDER_OPTIONS = [
  { value: "none", label: "No reminder" },
  { value: "15", label: "15 minutes before" },
  { value: "60", label: "1 hour before" },
  { value: "180", label: "3 hours before" },
  { value: "1440", label: "1 day before" },
] as const;

export const PLANNED_SESSIONS_KEY = ["/api/planned-sessions"] as const;

function localDateKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

export function sessionTime(startsAt: string): string {
  return new Date(startsAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Group sessions by the viewer's local calendar day ("YYYY-MM-DD"). */
export function groupSessionsByDate(
  sessions: PlannedSessionDto[]
): Record<string, PlannedSessionDto[]> {
  const grouped: Record<string, PlannedSessionDto[]> = {};
  for (const session of sessions) {
    const key = localDateKey(new Date(session.startsAt));
    (grouped[key] ??= []).push(session);
  }
  return grouped;
}

export function usePlannedSessions() {
  const { data } = useQuery<PlannedSessionDto[]>({ queryKey: PLANNED_SESSIONS_KEY });
  return useMemo(() => (Array.isArray(data) ? data : []), [data]);
}

/** Small marker shown in a calendar day cell. */
export function SessionChip({
  session,
  title,
  muted,
}: {
  session: PlannedSessionDto;
  title: string | undefined;
  muted?: boolean;
}) {
  return (
    <div
      className={`flex items-start gap-1 rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-xs ${muted ? "opacity-60" : ""}`}
      title={`${title ?? "Session"} at ${sessionTime(session.startsAt)}`}
    >
      <CalendarClock className="mt-0.5 h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {sessionTime(session.startsAt)} {title ?? "Session"}
      </span>
    </div>
  );
}

interface Draft {
  gameId: string;
  startsAt: string; // value of a datetime-local input, in the viewer's time zone
  durationMinutes: string;
  invitees: string; // comma-separated
  notes: string;
  reminder: string; // "none" or a number of minutes
  // Instant of the session being edited, kept so an unchanged start field is submitted as-is
  // (a local datetime-local value is ambiguous during a DST fall-back hour).
  originalStartsAt: string | null;
  // The local datetime-local string shown when editing opened; compared as-is on save so a time
  // zone change while the dialog is open cannot shift an unchanged start.
  originalLocalStartsAt: string | null;
}

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${localDateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultDraft(): Draft {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(20, 0, 0, 0);
  return {
    gameId: "",
    startsAt: toLocalInput(start),
    durationMinutes: "120",
    invitees: "",
    notes: "",
    reminder: "60",
    originalStartsAt: null,
    originalLocalStartsAt: null,
  };
}

function draftFromSession(session: PlannedSessionDto): Draft {
  return {
    gameId: session.gameId,
    startsAt: toLocalInput(new Date(session.startsAt)),
    durationMinutes: String(session.durationMinutes),
    invitees: session.invitees.join(", "),
    notes: session.notes ?? "",
    reminder: session.reminderMinutes === null ? "none" : String(session.reminderMinutes),
    originalStartsAt: session.startsAt,
    originalLocalStartsAt: toLocalInput(new Date(session.startsAt)),
  };
}

function bodyFromDraft(draft: Draft) {
  return {
    startsAt:
      draft.originalStartsAt && draft.startsAt === draft.originalLocalStartsAt
        ? draft.originalStartsAt
        : new Date(draft.startsAt).toISOString(),
    durationMinutes: Number(draft.durationMinutes),
    invitees: draft.invitees
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
    notes: draft.notes.trim() || null,
    reminderMinutes: draft.reminder === "none" ? null : Number(draft.reminder),
  };
}

/** Solo session planner: plan a game on a date with free-text invitees, export it as .ics. */
export default function PlannedSessions({ games }: { games: Game[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const sessions = usePlannedSessions();
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  // Bumped whenever the dialog is opened or closed, so a late save only closes its own dialog.
  const dialogGeneration = useRef(0);
  const [draft, setDraft] = useState<Draft>(defaultDraft);

  const titleById = useMemo(() => new Map(games.map((g) => [g.id, g.title])), [games]);
  const [multiplayerOnly, setMultiplayerOnly] = useState(true);
  const hasMultiplayerGames = useMemo(() => games.some(hasMultiplayerMode), [games]);
  const sortedGames = useMemo(() => {
    const filter = multiplayerOnly && hasMultiplayerGames;
    return games
      .filter((g) => !filter || hasMultiplayerMode(g) || g.id === draft.gameId)
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [games, multiplayerOnly, hasMultiplayerGames, draft.gameId]);
  const [showPast, setShowPast] = useState(false);
  const upcoming = useMemo(() => {
    if (showPast) return sessions;
    const cutoff = Date.now() - 24 * 3600_000;
    return sessions.filter((s) => new Date(s.startsAt).getTime() >= cutoff);
  }, [sessions, showPast]);
  const hasPast = sessions.length > upcoming.length || showPast;

  const fail = (fallback: string) => (error: Error) =>
    toast({
      description: error instanceof ApiError ? error.message : fallback,
      variant: "destructive",
    });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: PLANNED_SESSIONS_KEY });

  const closeDialog = () => {
    dialogGeneration.current += 1;
    setEditingId(null);
  };

  const save = useMutation<void, Error, { id: string | "new"; draft: Draft; generation: number }>({
    mutationFn: async ({ id, draft: value }) => {
      const body = bodyFromDraft(value);
      if (id === "new") {
        await apiRequest("POST", "/api/planned-sessions", { gameId: value.gameId, ...body });
      } else {
        await apiRequest("PATCH", `/api/planned-sessions/${id}`, body);
      }
    },
    onSuccess: (_result, variables) => {
      if (dialogGeneration.current === variables.generation) closeDialog();
      refresh();
    },
    onError: fail("Could not save the session"),
  });

  const remove = useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await apiRequest("DELETE", `/api/planned-sessions/${id}`);
    },
    onSuccess: refresh,
    onError: fail("Could not delete the session"),
  });

  const exportIcs = async (session?: PlannedSessionDto) => {
    try {
      const url = session
        ? `/api/planned-sessions/${session.id}/ics`
        : "/api/planned-sessions/export.ics";
      const res = await apiRequest("GET", url);
      const objectUrl = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = session ? "questarr-session.ics" : "questarr-sessions.ics";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      fail("Could not export the calendar file")(error as Error);
    }
  };

  const openNew = () => {
    dialogGeneration.current += 1;
    setDraft(defaultDraft());
    setEditingId("new");
  };
  const openEdit = (session: PlannedSessionDto) => {
    dialogGeneration.current += 1;
    setDraft(draftFromSession(session));
    setEditingId(session.id);
  };

  const minutes = Number(draft.durationMinutes);
  const valid =
    (editingId !== "new" || draft.gameId !== "") &&
    draft.startsAt !== "" &&
    Number.isInteger(minutes) &&
    minutes >= 5 &&
    minutes <= 1440;

  return (
    <section aria-labelledby="planned-sessions-heading" className="mt-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="planned-sessions-heading" className="text-lg font-semibold">
            Planned sessions
          </h2>
          <p className="text-sm text-muted-foreground">
            Plan when you play, and add it to your own calendar app.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPast && (
            <Button variant="ghost" size="sm" onClick={() => setShowPast((v) => !v)}>
              {showPast ? "Hide past sessions" : "Show past sessions"}
            </Button>
          )}
          {sessions.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => void exportIcs()}>
              <Download className="mr-1 h-4 w-4" aria-hidden="true" />
              Export all (.ics)
            </Button>
          )}
          <Button size="sm" onClick={openNew}>
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            Plan a session
          </Button>
        </div>
      </div>

      {upcoming.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No sessions planned yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {upcoming.map((session) => {
            const start = new Date(session.startsAt);
            return (
              <li
                key={session.id}
                className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {titleById.get(session.gameId) ?? "Unknown game"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {start.toLocaleDateString(undefined, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                    })}{" "}
                    at {sessionTime(session.startsAt)} · {session.durationMinutes} min
                  </p>
                  {session.invitees.length > 0 && (
                    <p className="flex items-center gap-1 text-sm text-muted-foreground">
                      <Users className="h-3.5 w-3.5" aria-hidden="true" />
                      {session.invitees.join(", ")}
                    </p>
                  )}
                  {session.notes && <p className="mt-1 text-sm">{session.notes}</p>}
                </div>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Download calendar event"
                    onClick={() => void exportIcs(session)}
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Edit session"
                    onClick={() => openEdit(session)}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Delete session"
                    onClick={() => remove.mutate(session.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={editingId !== null} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId === "new" ? "Plan a session" : "Edit session"}</DialogTitle>
            <DialogDescription>
              Invitees are just names for your own reference; only you get the reminder.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="session-game">Game</Label>
              {editingId === "new" ? (
                <Select
                  value={draft.gameId}
                  onValueChange={(v) => setDraft({ ...draft, gameId: v })}
                >
                  <SelectTrigger id="session-game">
                    <SelectValue placeholder="Choose a game" />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedGames.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p id="session-game" className="text-sm">
                  {titleById.get(draft.gameId) ?? "Unknown game"}
                </p>
              )}
              {editingId === "new" && hasMultiplayerGames && (
                <div className="flex items-center gap-2 pt-1">
                  <Checkbox
                    id="session-multiplayer-only"
                    checked={multiplayerOnly}
                    onCheckedChange={(checked) => setMultiplayerOnly(checked === true)}
                  />
                  <Label htmlFor="session-multiplayer-only" className="text-sm font-normal">
                    Only co-op / multiplayer games
                  </Label>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="session-start">Start</Label>
                <Input
                  id="session-start"
                  type="datetime-local"
                  value={draft.startsAt}
                  onChange={(e) => setDraft({ ...draft, startsAt: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="session-duration">Duration (minutes)</Label>
                <Input
                  id="session-duration"
                  type="number"
                  min={5}
                  max={1440}
                  value={draft.durationMinutes}
                  onChange={(e) => setDraft({ ...draft, durationMinutes: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="session-invitees">Playing with</Label>
              <Input
                id="session-invitees"
                placeholder="Sam, Alex"
                value={draft.invitees}
                onChange={(e) => setDraft({ ...draft, invitees: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="session-reminder">Reminder</Label>
              <Select
                value={draft.reminder}
                onValueChange={(v) => setDraft({ ...draft, reminder: v })}
              >
                <SelectTrigger id="session-reminder">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REMINDER_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="session-notes">Notes</Label>
              <Textarea
                id="session-notes"
                value={draft.notes}
                maxLength={2000}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>
              Cancel
            </Button>
            <Button
              disabled={!valid || save.isPending}
              onClick={() =>
                editingId &&
                save.mutate({ id: editingId, draft, generation: dialogGeneration.current })
              }
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

import { useMemo, useState } from "react";
import { Radio } from "lucide-react";
import type { Game } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useOptionalSoundtrackPlayer, type QueueItem } from "@/lib/soundtrack-player";

const ANY = "any";
const STATUSES = [
  { value: "all", label: "All my games" },
  { value: "playing", label: "Playing" },
  { value: "completed", label: "Completed" },
  { value: "shelved", label: "Shelved" },
  { value: "owned", label: "Owned, not started" },
];

async function fetchBatch(status: string, genre: string): Promise<QueueItem[]> {
  const params = new URLSearchParams({ status, genre });
  const res = await apiRequest("GET", `/api/radio?${params.toString()}`);
  return ((await res.json()) as { items: QueueItem[] }).items;
}

/** Shuffles soundtracks across the library, narrowed by status and genre. */
export default function SoundtrackRadio({ games }: Readonly<{ games: readonly Game[] }>) {
  const player = useOptionalSoundtrackPlayer();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("all");
  const [genre, setGenre] = useState(ANY);
  const [starting, setStarting] = useState(false);

  const genres = useMemo(
    () => [...new Set(games.flatMap((g) => g.genres ?? []))].sort((a, b) => a.localeCompare(b)),
    [games]
  );

  if (!player) return null;

  const start = async () => {
    setStarting(true);
    const chosen = genre === ANY ? "" : genre;
    try {
      const items = await fetchBatch(status, chosen);
      if (items.length === 0) {
        toast({
          title: "Nothing to play",
          description: "No soundtrack was found for these games.",
        });
        return;
      }
      player.playRadio(items, () => fetchBatch(status, chosen));
      setOpen(false);
    } catch {
      toast({ title: "Could not start the radio", variant: "destructive" });
    } finally {
      setStarting(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-2" aria-label="Soundtrack radio">
          <Radio className="h-4 w-4" />
          <span className="hidden sm:inline">Radio</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-3">
        <p className="text-sm text-muted-foreground">Shuffle the soundtracks of your games.</p>
        <div className="space-y-1">
          <Label htmlFor="radio-status">Games</Label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger id="radio-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUSES.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="radio-genre">Genre</Label>
          <Select value={genre} onValueChange={setGenre}>
            <SelectTrigger id="radio-genre">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Any genre</SelectItem>
              {genres.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button className="w-full" onClick={start} disabled={starting}>
          {starting ? "Looking for music…" : "Start radio"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

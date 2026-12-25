import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  useSoundtrackPlayer,
  type SoundtrackSource,
  type SoundtrackTrack,
} from "@/lib/soundtrack-player";

interface GameSoundtrackProps {
  readonly gameId: string;
  readonly gameTitle: string;
  readonly coverUrl?: string | null | undefined;
  readonly tracks: readonly SoundtrackTrack[];
  readonly source?: SoundtrackSource;
  readonly server?: string | undefined;
}

/** Artist and album from the file's tags, or else the folder it sits in. */
const details = (track: SoundtrackTrack) =>
  [track.artist, track.album].filter(Boolean).join(" · ") || track.folder;

/** Track list for a game's soundtrack, from its folder or from the music server. */
export default function GameSoundtrack({
  gameId,
  gameTitle,
  coverUrl,
  tracks,
  source = "local",
  server,
}: GameSoundtrackProps) {
  const player = useSoundtrackPlayer();

  const items = tracks.map((track) => ({ source, server, gameId, gameTitle, coverUrl, track }));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {tracks.length} track{tracks.length === 1 ? "" : "s"}
          {source === "local" ? " found in the game folder" : ""}
        </p>
        <Button size="sm" onClick={() => player.playQueue(items, 0)}>
          <Play className="mr-1 h-4 w-4" />
          Play all
        </Button>
      </div>
      <ol className="divide-y divide-border rounded-md border border-border">
        {tracks.map((track, i) => {
          // The same id on another source or server is a different song.
          const isCurrent =
            player.current?.gameId === gameId &&
            player.current.track.id === track.id &&
            (player.current.source ?? "local") === source &&
            player.current.server === server;
          return (
            <li key={track.id} className="flex items-center gap-2 px-2 py-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-10 w-10 shrink-0"
                aria-label={`${isCurrent && player.playing ? "Pause" : "Play"} ${track.title}`}
                onClick={() => (isCurrent ? player.toggle() : player.playQueue(items, i))}
              >
                {isCurrent && player.playing ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
              </Button>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm ${isCurrent ? "font-semibold text-primary" : ""}`}>
                  {track.title}
                </p>
                {details(track) ? (
                  <p className="truncate text-xs text-muted-foreground">{details(track)}</p>
                ) : null}
              </div>
              <span className="text-xs uppercase text-muted-foreground">{track.format}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

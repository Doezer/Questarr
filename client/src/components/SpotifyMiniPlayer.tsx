import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpotifyPlayer } from "@/lib/spotify-player";

/** Docked where the soundtrack player sits; only one of the two can be playing. */
export default function SpotifyMiniPlayer() {
  const player = useSpotifyPlayer();
  const { current } = player;
  if (!current) return null;

  return (
    <aside
      aria-label="Spotify player"
      className="fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 rounded-lg border border-border bg-card/95 px-3 py-2 shadow-lg backdrop-blur-lg md:inset-x-auto md:bottom-4 md:right-4 md:w-[26rem]"
    >
      <div className="flex items-center gap-3">
        {current.image && (
          <img src={current.image} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" aria-live="polite">
            {current.title}
          </p>
          <p className="truncate text-xs text-muted-foreground">{current.artist}</p>
          <a
            href={`https://open.spotify.com/album/${current.albumId}`}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-primary underline"
          >
            Listen on Spotify
          </a>
        </div>
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            aria-label="Previous Spotify track"
            onClick={player.previous}
          >
            <SkipBack className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            aria-label={player.playing ? "Pause Spotify" : "Resume Spotify"}
            onClick={player.toggle}
          >
            {player.playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            aria-label="Next Spotify track"
            onClick={player.next}
          >
            <SkipForward className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            aria-label="Close Spotify player"
            onClick={player.close}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </aside>
  );
}

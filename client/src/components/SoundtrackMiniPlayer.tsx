import { Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useSoundtrackPlayer } from "@/lib/soundtrack-player";

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Persistent player docked above the mobile nav (bottom of the screen on desktop). */
export default function SoundtrackMiniPlayer() {
  const player = useSoundtrackPlayer();
  const { current } = player;
  if (!current) return null;

  const hasPrevious = player.index > 0;
  const hasNext = player.index + 1 < player.queue.length;

  return (
    <aside
      aria-label="Soundtrack player"
      className="fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 rounded-lg border border-border bg-card/95 px-3 py-2 shadow-lg backdrop-blur-lg md:inset-x-auto md:bottom-4 md:right-4 md:w-[26rem]"
    >
      <div className="flex items-center gap-3">
        {current.coverUrl ? (
          <img
            src={current.coverUrl}
            alt=""
            className="h-10 w-8 shrink-0 rounded object-cover"
            loading="lazy"
          />
        ) : null}
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="truncate text-sm font-medium">{current.track.title}</p>
          <p className="truncate text-xs text-muted-foreground">
            {player.radio ? `Radio · ${current.gameTitle}` : current.gameTitle}
          </p>
        </div>
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Previous track"
            onClick={player.previous}
            disabled={!hasPrevious && player.position <= 3}
            className="h-10 w-10"
          >
            <SkipBack className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={player.playing ? "Pause" : "Play"}
            onClick={player.toggle}
            className="h-10 w-10"
          >
            {player.playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Next track"
            onClick={player.next}
            disabled={!hasNext}
            className="h-10 w-10"
          >
            <SkipForward className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close player"
            onClick={player.close}
            className="h-10 w-10"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">
          {formatTime(player.position)}
        </span>
        <Slider
          aria-label="Seek"
          min={0}
          max={player.duration > 0 ? player.duration : 1}
          step={1}
          value={[Math.min(player.position, player.duration || 0)]}
          onValueChange={([value]) => player.seek(value ?? 0)}
          className="flex-1"
        />
        <span className="w-9 text-[11px] tabular-nums text-muted-foreground">
          {formatTime(player.duration)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={player.volume === 0 ? "Unmute" : "Mute"}
          onClick={() => player.setVolume(player.volume === 0 ? 0.8 : 0)}
          className="h-10 w-10 shrink-0"
        >
          {player.volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </Button>
        <Slider
          aria-label="Volume"
          min={0}
          max={1}
          step={0.05}
          value={[player.volume]}
          onValueChange={([value]) => player.setVolume(value ?? 0)}
          className="hidden w-20 md:flex"
        />
      </div>
    </aside>
  );
}

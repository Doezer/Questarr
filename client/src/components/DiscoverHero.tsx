import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Game } from "@shared/schema";
import { useGameDetailsLink } from "@/hooks/use-game-details-link";

interface DiscoverHeroProps {
  game: Game;
  /** Why the game was picked, e.g. "Because you finished Hades". */
  reason?: string | null;
  onTrackGame: (game: Game) => void;
  onSeeMore: () => void;
}

/** The single best pick, large, with the reason it was chosen and one-tap actions. */
export default function DiscoverHero({ game, reason, onTrackGame, onSeeMore }: DiscoverHeroProps) {
  const details = useGameDetailsLink(game);
  const facts = [game.genres?.[0], game.releaseDate?.slice(0, 4)].filter(Boolean).join(" · ");
  return (
    <section
      aria-labelledby="discover-hero-title"
      className="relative isolate flex min-h-56 items-end overflow-hidden rounded-xl border bg-card"
      data-testid="discover-hero"
    >
      {game.coverUrl && (
        <img
          src={game.coverUrl}
          alt=""
          className="absolute inset-0 -z-20 h-full w-full object-cover object-top opacity-60 blur-sm"
        />
      )}
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-background via-background/70 to-transparent" />
      <div className="flex w-full flex-col gap-3 p-4 sm:p-6">
        {reason && (
          <p className="w-fit rounded-full bg-primary/20 px-3 py-1 text-xs font-medium text-primary-foreground/90">
            Top pick for you · {reason}
          </p>
        )}
        <div>
          <h2 id="discover-hero-title" className="text-2xl font-bold tracking-tight">
            {game.title}
          </h2>
          {facts && <p className="text-sm text-muted-foreground">{facts}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11 gap-2 sm:min-h-9"
            onClick={() => onTrackGame(game)}
            data-testid="hero-add"
          >
            <Plus className="h-4 w-4" />
            Add to wishlist
          </Button>
          <Button
            variant="secondary"
            className="min-h-11 sm:min-h-9"
            onClick={(e) => details.openDetails(e)}
            data-testid="hero-details"
          >
            Details
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 sm:min-h-9"
            onClick={onSeeMore}
            data-testid="hero-more"
          >
            More picks
          </Button>
        </div>
      </div>
    </section>
  );
}

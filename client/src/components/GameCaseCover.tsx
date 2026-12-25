import { useCallback, useState } from "react";
import { RotateCw } from "lucide-react";
import type { Game } from "@shared/schema";
import { coverSrc } from "@/lib/cover";
import { cn } from "@/lib/utils";

interface GameCaseCoverProps {
  readonly game: Readonly<
    Pick<
      Game,
      | "id"
      | "title"
      | "coverUrl"
      | "summary"
      | "screenshots"
      | "gameModes"
      | "genres"
      | "platforms"
      | "ageRatings"
    >
  >;
  readonly className?: string;
}

/**
 * A game cover that flips over like a physical case. The front is the cover art, the back is
 * generated from stored metadata (summary, screenshots, modes, platforms). Sections without data
 * are left out. The flip is a button, so it works with touch and keyboard, and the animation is
 * disabled under prefers-reduced-motion (the faces then swap instantly).
 */
export function GameCaseCover({ game, className }: GameCaseCoverProps) {
  const [flipped, setFlipped] = useState(false);
  const toggle = useCallback(() => setFlipped((f) => !f), []);

  const summary = game.summary?.trim();
  const shots = (game.screenshots ?? []).slice(0, 3);
  const modes = game.gameModes ?? [];
  const ageRatings = game.ageRatings ?? [];
  const platforms = (game.platforms ?? []).slice(0, 4);
  const genres = (game.genres ?? []).slice(0, 3);

  const faceBase =
    "absolute inset-0 overflow-hidden rounded-lg shadow-xl [backface-visibility:hidden]";

  return (
    <div className={cn("relative", className)} style={{ aspectRatio: "3/4" }}>
      <div className="h-full w-full [perspective:1200px]">
        <div
          className={cn(
            "relative h-full w-full transition-transform duration-700 [transform-style:preserve-3d] motion-reduce:transition-none",
            flipped && "[transform:rotateY(180deg)]"
          )}
          data-testid={`case-inner-${game.id}`}
          data-flipped={flipped}
        >
          <div className={faceBase} aria-hidden={flipped}>
            <img
              src={coverSrc(game.coverUrl)}
              alt={`${game.title} cover`}
              className="h-full w-full object-cover"
              data-testid={`img-cover-${game.id}`}
            />
            <div className="pointer-events-none absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/50 to-transparent" />
          </div>
          <section
            className={cn(
              faceBase,
              "flex flex-col gap-2 overflow-y-auto border border-border bg-card p-2 pb-10 text-[0.6rem] leading-tight [transform:rotateY(180deg)] sm:p-3 sm:pb-12 sm:text-xs [&>*]:shrink-0"
            )}
            aria-hidden={!flipped}
            data-testid={`case-back-${game.id}`}
            // inert keeps the hidden face out of tab order and the accessibility tree
            {...(!flipped ? { inert: true } : {})}
            tabIndex={flipped ? 0 : -1}
            aria-label={`${game.title} case back`}
          >
            <div className="flex items-start justify-between gap-1">
              <p className="truncate font-semibold text-foreground">{game.title}</p>
              {ageRatings.length > 0 && (
                <ul className="flex shrink-0 flex-wrap justify-end gap-1" aria-label="Age ratings">
                  {ageRatings.map((rating) => (
                    <li
                      key={rating}
                      className="rounded border border-border px-1 font-semibold text-foreground"
                    >
                      {rating}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {summary && <p className="line-clamp-6 text-muted-foreground">{summary}</p>}
            {shots.length > 0 && (
              <div className="grid grid-cols-3 gap-1">
                {shots.map((src) => (
                  <img
                    key={src}
                    src={src}
                    alt=""
                    loading="lazy"
                    className="aspect-video w-full rounded-sm object-cover"
                  />
                ))}
              </div>
            )}
            {modes.length > 0 && (
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Modes:</span> {modes.join(", ")}
              </p>
            )}
            {genres.length > 0 && (
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Genres:</span> {genres.join(", ")}
              </p>
            )}
            {platforms.length > 0 && (
              <p className="mt-auto pr-9 text-muted-foreground">{platforms.join(" · ")}</p>
            )}
          </section>
        </div>
      </div>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={flipped}
        aria-label={flipped ? "Show front of case" : "Show back of case"}
        data-testid={`button-flip-case-${game.id}`}
        className="absolute bottom-1.5 right-1.5 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur hover:bg-black/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        <RotateCw className="h-4 w-4" />
      </button>
    </div>
  );
}

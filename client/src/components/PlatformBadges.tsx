import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { platformBadgeSummary, shortPlatformName } from "@/lib/platform-labels";

interface PlatformBadgesProps {
  platforms: readonly string[] | null | undefined;
  /** Platform picked on Discover: listed first so the filter is visible on every card. */
  highlight?: string | undefined;
  gameId: string;
}

/** Compact platform badges for a cover: the first name, then "+N" with the rest in its title. */
export default function PlatformBadges({
  platforms,
  highlight,
  gameId,
}: Readonly<PlatformBadgesProps>) {
  const ordered = highlight
    ? [...(platforms ?? [])].sort((a, b) => Number(b === highlight) - Number(a === highlight))
    : (platforms ?? []);
  const { shown, extra } = platformBadgeSummary(ordered, 1);
  if (shown.length === 0) return null;
  const all = [...new Set(ordered)].join(", ");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Above the cover's hover overlay (z-10), and focusable so the tooltip works by keyboard. */}
        <div
          tabIndex={0}
          role="group"
          aria-label={`Platforms: ${all}`}
          className="absolute bottom-1.5 left-1.5 z-10 flex max-w-[calc(100%-0.75rem)] items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:bottom-2 sm:left-2"
          data-testid={`platform-badges-${gameId}`}
        >
          {shown.map((name) => (
            <Badge
              key={name}
              variant="secondary"
              className="min-w-0 max-w-full truncate bg-background/80 px-1.5 text-[10px] backdrop-blur-sm sm:text-xs"
            >
              {shortPlatformName(name)}
            </Badge>
          ))}
          {extra > 0 && (
            <Badge
              variant="secondary"
              className="shrink-0 bg-background/80 px-1.5 text-[10px] backdrop-blur-sm sm:text-xs"
            >
              +{extra}
            </Badge>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent side="top">
        <p>{all}</p>
      </TooltipContent>
    </Tooltip>
  );
}

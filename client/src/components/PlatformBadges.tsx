import { Badge } from "@/components/ui/badge";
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
    <div
      className="absolute bottom-1.5 left-1.5 flex max-w-[calc(100%-0.75rem)] items-center gap-0.5 sm:bottom-2 sm:left-2"
      title={all}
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
          aria-label={`${extra} more platforms: ${all}`}
        >
          +{extra}
        </Badge>
      )}
    </div>
  );
}

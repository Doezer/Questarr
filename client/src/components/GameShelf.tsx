import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Game } from "@shared/schema";
import { coverSrc } from "@/lib/cover";
import { cn } from "@/lib/utils";
import { useGameDetailsLink } from "@/hooks/use-game-details-link";

/** Narrowest case we are willing to draw, in px (including the gap between cases). */
const MIN_CASE_WIDTH = 120;
const DEFAULT_PER_ROW = 4;
/** The shelf board under the cases: `mt-1` (4px) plus `h-3` (12px). */
const ROW_EXTRA_HEIGHT = 16;
/** Horizontal padding of a shelf (`px-3` on both sides). */
const ROW_PADDING = 24;
/** Gap between cases: `gap-3`, or `gap-4` from the `sm` breakpoint (640px). */
const CASE_GAP = 12;
const CASE_GAP_SM = 16;
const SM_BREAKPOINT = 640;
const INITIAL_VISIBLE_SHELVES = 3;
const OFFSCREEN_MARGIN = "600px 0px";

interface GameShelfProps {
  readonly games: readonly Game[];
  /** Upper bound for cases per shelf; the real count shrinks on narrow screens. */
  readonly columns?: number;
  readonly isFetching?: boolean;
}

/** How many cases fit on one shelf for a container this wide. */
export function casesPerShelf(width: number, columns: number): number {
  if (width <= 0) return Math.min(columns, DEFAULT_PER_ROW);
  return Math.max(2, Math.min(columns, Math.floor(width / MIN_CASE_WIDTH)));
}

/** Splits games into shelves of `perRow` cases. */
export function chunkIntoShelves<T>(items: readonly T[], perRow: number): T[][] {
  const size = Math.max(1, perRow);
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/** The nearest ancestor that scrolls, so shelves are measured against it and not the page. */
function findScrollParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
  }
  return null;
}

const ShelfCase = memo(function ShelfCase({ game }: { readonly game: Game }) {
  const { href, openDetails, onAuxClick } = useGameDetailsLink(game);
  const hasCover = Boolean(game.coverUrl);

  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        openDetails(event);
      }}
      onAuxClick={onAuxClick}
      aria-label={game.title}
      className="group relative block min-w-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary"
      data-testid={`shelf-case-${game.id}`}
    >
      <div
        className="relative w-full overflow-hidden rounded-md shadow-lg transition-transform duration-200 group-hover:-translate-y-1 group-focus-visible:-translate-y-1 motion-reduce:transition-none"
        style={{ aspectRatio: "3/4" }}
      >
        <img
          src={coverSrc(game.coverUrl)}
          alt=""
          loading="lazy"
          className="h-full w-full object-cover"
        />
        {/* Case spine highlight */}
        <div className="pointer-events-none absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/50 to-transparent" />
        {!hasCover && (
          <span className="absolute inset-x-0 bottom-0 line-clamp-3 bg-black/70 p-2 text-center text-xs font-medium text-white">
            {game.title}
          </span>
        )}
      </div>
    </a>
  );
});

interface ShelfRowProps {
  readonly games: readonly Game[];
  readonly perRow: number;
  readonly estimatedHeight: number;
  /** The top shelves mount at once, so there is no empty flash before the observer reports. */
  readonly initiallyVisible: boolean;
}

/**
 * One shelf. Rows far outside the viewport are replaced by a spacer of the same height, so a large
 * library mounts only the cases near the screen instead of thousands of images.
 */
const ShelfRow = memo(function ShelfRow({
  games,
  perRow,
  estimatedHeight,
  initiallyVisible,
}: ShelfRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  // A measurement only counts for the estimate it was taken under (width and shelf size).
  const measured = useRef<{ height: number; estimate: number } | null>(null);
  const [visible, setVisible] = useState(
    initiallyVisible || typeof IntersectionObserver === "undefined"
  );
  // What the observer last reported, so a row that held focus can hide once focus leaves.
  const intersecting = useRef(true);

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        intersecting.current = entry.isIntersecting;
        // Unmounting the focused case would drop keyboard focus to the page.
        if (!entry.isIntersecting && node.contains(document.activeElement)) return;
        if (!entry.isIntersecting && node.offsetHeight > 0)
          measured.current = { height: node.offsetHeight, estimate: estimatedHeight };
        setVisible(entry.isIntersecting);
      },
      // The Library scrolls inside its own container, which clips the rows before the viewport
      // does: use it as the root so the overscan margin reaches the shelves below the fold.
      { root: findScrollParent(node), rootMargin: OFFSCREEN_MARGIN }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [estimatedHeight]);

  const spacerHeight =
    measured.current?.estimate === estimatedHeight ? measured.current.height : estimatedHeight;

  return (
    <div
      ref={ref}
      style={visible ? undefined : { height: spacerHeight }}
      data-testid="shelf-row"
      data-mounted={visible}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (intersecting.current || (next instanceof Node && event.currentTarget.contains(next)))
          return;
        const node = ref.current;
        if (node && node.offsetHeight > 0)
          measured.current = { height: node.offsetHeight, estimate: estimatedHeight };
        setVisible(false);
      }}
    >
      {visible && (
        <>
          <ul
            className="m-0 grid list-none gap-3 p-0 px-3 sm:gap-4"
            style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
          >
            {games.map((game) => (
              <li key={game.id} className="min-w-0">
                <ShelfCase game={game} />
              </li>
            ))}
          </ul>
          {/* The shelf board the cases stand on */}
          <div
            aria-hidden="true"
            className="mt-1 h-3 rounded-sm bg-gradient-to-b from-muted to-muted/40 shadow-[0_6px_10px_-4px_rgba(0,0,0,0.6)]"
          />
        </>
      )}
    </div>
  );
});

export default function GameShelf({ games, columns = 6, isFetching = false }: GameShelfProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const perRow = casesPerShelf(width, columns);
  const shelves = useMemo(() => chunkIntoShelves(games, perRow), [games, perRow]);
  const estimatedHeight = useMemo(() => {
    const gap =
      typeof window !== "undefined" && window.innerWidth >= SM_BREAKPOINT ? CASE_GAP_SM : CASE_GAP;
    const caseWidth = width > 0 ? (width - ROW_PADDING - gap * (perRow - 1)) / perRow : 150;
    return Math.round((caseWidth * 4) / 3 + ROW_EXTRA_HEIGHT);
  }, [width, perRow]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex flex-col gap-6 transition-opacity duration-200",
        isFetching && "pointer-events-none opacity-50"
      )}
      data-testid="grid-games"
      aria-busy={isFetching}
    >
      {shelves.map((row, index) => (
        <ShelfRow
          key={row[0]?.id ?? index}
          games={row}
          perRow={perRow}
          estimatedHeight={estimatedHeight}
          initiallyVisible={index < INITIAL_VISIBLE_SHELVES}
        />
      ))}
    </div>
  );
}

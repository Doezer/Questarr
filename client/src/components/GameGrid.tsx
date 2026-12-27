import React, { useMemo } from "react";
import GameCard from "./GameCard";
import CompactGameCard from "./CompactGameCard";
import { type Game, type DownloadSummary } from "@shared/schema";
import { type GameStatus } from "./StatusBadge";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import GameShelf from "./GameShelf";
import WindowedRows from "./WindowedRows";
import { columnsAtWidth, gridColumnClasses } from "@/lib/grid-columns";
import { useViewportWidth } from "@/hooks/use-viewport-width";

/** Below this many games every card is drawn; above it only the ones near the screen are. */
export const WINDOWING_THRESHOLD = 100;
const GRID_ROW_ESTIMATE = 430;
const LIST_ROW_ESTIMATE = { comfortable: 85, compact: 36 } as const;
const MOBILE_LIST_ROW_ESTIMATE = 260;

interface GameGridProps {
  games: Game[];
  onStatusChange?: (gameId: string, newStatus: GameStatus) => void;
  onViewDetails?: (gameId: string) => void;
  onTrackGame?: (game: Game) => void;
  onToggleHidden?: (gameId: string, hidden: boolean) => void;
  isDiscovery?: boolean;
  isLoading?: boolean;
  isFetching?: boolean;
  columns?: number;
  viewMode?: "grid" | "list" | "shelf";
  density?: "comfortable" | "compact";
  downloadSummaries?: Record<string, DownloadSummary>;
}

export default function GameGrid({
  games,
  onStatusChange,
  onViewDetails,
  onTrackGame,
  onToggleHidden,
  isDiscovery = false,
  isLoading = false,
  isFetching = false,
  columns = 5,
  viewMode = "grid",
  density = "comfortable",
  downloadSummaries,
}: GameGridProps) {
  const isMobile = useIsMobile();
  const viewportWidth = useViewportWidth();
  const windowed = games.length > WINDOWING_THRESHOLD;

  // Map column count to tailwind classes
  const gridColsClass = useMemo(() => {
    if (viewMode === "list") return "grid-cols-1";
    return gridColumnClasses(columns);
  }, [columns, viewMode]);

  const perRow = useMemo(
    () => columnsAtWidth(gridColsClass, viewportWidth),
    [gridColsClass, viewportWidth]
  );

  if (isLoading) {
    return (
      <div className={cn("grid gap-4", gridColsClass)} data-testid="grid-games-loading">
        {Array.from({ length: 20 }).map((_, index) => (
          <div
            key={index}
            className={cn(
              "animate-pulse bg-muted rounded-md",
              viewMode === "list" ? "h-24 w-full" : "min-w-[150px] min-h-[200px]"
            )}
          >
            {viewMode === "grid" && (
              <div className="bg-muted-foreground/10 rounded-md aspect-[3/4] w-full max-w-[225px] max-h-[300px] mx-auto mb-4"></div>
            )}
            <div className="space-y-2 p-4">
              <div className="h-4 bg-muted-foreground/10 rounded w-3/4"></div>
              <div className="h-3 bg-muted-foreground/10 rounded w-1/2"></div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="text-center py-12" data-testid="text-no-games">
        <div className="text-muted-foreground text-lg mb-2">No games found</div>
        <div className="text-sm text-muted-foreground">Try adjusting your search or filters</div>
      </div>
    );
  }

  if (viewMode === "shelf") {
    return <GameShelf games={games} columns={columns} isFetching={isFetching} />;
  }

  if (viewMode === "list") {
    if (isMobile) {
      const renderMobileCard = (game: Game) => (
        <CompactGameCard
          key={game.id}
          game={game}
          onStatusChange={onStatusChange}
          onViewDetails={onViewDetails}
          onToggleHidden={onToggleHidden}
          isDiscovery={isDiscovery}
          density={density}
          downloadSummary={downloadSummaries?.[game.id]}
          mobileLayout={true}
        />
      );
      const mobileClass = cn(
        "transition-opacity duration-200",
        isFetching && "opacity-50 pointer-events-none"
      );
      if (windowed) {
        return (
          <WindowedRows
            count={games.length}
            estimateRowHeight={MOBILE_LIST_ROW_ESTIMATE}
            renderRow={(index) => {
              const game = games[index];
              return game ? renderMobileCard(game) : null;
            }}
            rowClassName="pb-3"
            className={mobileClass}
            data-testid="grid-games"
            aria-busy={isFetching}
          />
        );
      }
      return (
        <div
          className={cn("space-y-3", mobileClass)}
          data-testid="grid-games"
          aria-busy={isFetching}
        >
          {games.map(renderMobileCard)}
        </div>
      );
    }

    const renderRow = (game: Game) => (
      <CompactGameCard
        key={game.id}
        game={game}
        onStatusChange={onStatusChange}
        onViewDetails={onViewDetails}
        onToggleHidden={onToggleHidden}
        isDiscovery={isDiscovery}
        density={density}
        downloadSummary={downloadSummaries?.[game.id]}
        useSubgrid={true}
      />
    );
    const rows = windowed ? null : games.map(renderRow);

    const listContainerClass = cn(
      "grid rounded-lg border border-border bg-card overflow-hidden transition-opacity duration-200",
      isFetching && "opacity-50 pointer-events-none"
    );

    const headerCellClass =
      "text-[10px] uppercase tracking-widest text-muted-foreground font-medium";

    const comfortable = density === "comfortable";
    const containerClass = cn(listContainerClass, comfortable ? "gap-x-3 px-3" : "gap-x-2 px-2");
    const containerStyle = {
      gridTemplateColumns: comfortable
        ? "52px 1fr 180px 64px 64px 76px 90px 90px auto"
        : "1fr 180px 64px 64px 76px 90px 90px auto",
    };
    const header = comfortable ? (
      <div
        className="col-span-full grid items-center py-2 border-b border-border bg-muted/40"
        style={{ gridTemplateColumns: "subgrid" }}
      >
        <div />
        <span className={headerCellClass}>Title</span>
        <span className={headerCellClass}>Genres</span>
        <span className={cn(headerCellClass, "text-center")}>Score</span>
        <span className={cn(headerCellClass, "text-center")}>My Score</span>
        <span className={cn(headerCellClass, "text-center")}>Release</span>
        <span className={cn(headerCellClass, "text-center")}>Status</span>
        <span className={cn(headerCellClass, "text-center")}>Type</span>
        <div />
      </div>
    ) : (
      <div
        className="col-span-full grid items-center py-1 border-b border-border bg-muted/40"
        style={{ gridTemplateColumns: "subgrid" }}
      >
        <span className={headerCellClass}>Title</span>
        <span className={headerCellClass}>Genres</span>
        <span className={cn(headerCellClass, "text-center")}>Score</span>
        <span className={cn(headerCellClass, "text-center")}>My Score</span>
        <span className={cn(headerCellClass, "text-center")}>Release</span>
        <span className={cn(headerCellClass, "text-center")}>Status</span>
        <span className={cn(headerCellClass, "text-center")}>Type</span>
        <div />
      </div>
    );

    if (windowed) {
      return (
        <WindowedRows
          count={games.length}
          estimateRowHeight={LIST_ROW_ESTIMATE[density]}
          renderRow={(index) => {
            const game = games[index];
            return game ? renderRow(game) : null;
          }}
          rowStyle={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "subgrid" }}
          className={containerClass}
          style={containerStyle}
          header={header}
          data-testid="grid-games"
          aria-busy={isFetching}
        />
      );
    }

    return (
      <div
        className={containerClass}
        style={containerStyle}
        data-testid="grid-games"
        aria-busy={isFetching}
      >
        {header}
        {rows}
      </div>
    );
  }
  const renderCard = (game: Game) => (
    <GameCard
      key={game.id}
      game={game}
      onStatusChange={onStatusChange}
      onViewDetails={onViewDetails}
      onTrackGame={onTrackGame}
      onToggleHidden={onToggleHidden}
      isDiscovery={isDiscovery}
      downloadSummary={downloadSummaries?.[game.id]}
    />
  );
  const fetchingClass = isFetching ? "opacity-50 pointer-events-none" : "";

  if (windowed) {
    const rowCount = Math.ceil(games.length / perRow);
    return (
      <WindowedRows
        count={rowCount}
        estimateRowHeight={GRID_ROW_ESTIMATE}
        renderRow={(index) => (
          <div className={cn("grid min-w-0 gap-2 sm:gap-4", gridColsClass)}>
            {games.slice(index * perRow, (index + 1) * perRow).map(renderCard)}
          </div>
        )}
        rowClassName="pb-2 sm:pb-4"
        className={cn("min-w-0 transition-opacity duration-200", fetchingClass)}
        data-testid="grid-games"
        aria-busy={isFetching}
      />
    );
  }

  return (
    <div
      className={cn(
        "grid min-w-0 gap-2 sm:gap-4 transition-opacity duration-200",
        gridColsClass,
        fetchingClass
      )}
      data-testid="grid-games"
      aria-busy={isFetching}
    >
      {games.map(renderCard)}
    </div>
  );
}

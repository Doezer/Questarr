import { coverSrc } from "@/lib/cover";
import React, { useState, memo, useRef, useEffect, lazy, Suspense } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Download, Star, Calendar, Eye, EyeOff, Loader2, Trophy } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { TagList } from "@/components/ui/tag-list";
import StatusBadge, { type GameStatus } from "./StatusBadge";
import StatusPicker from "./StatusPicker";
import { type Game, type DownloadSummary } from "@shared/schema";
import DownloadIndicator from "./DownloadIndicator";
import PlatformBadges from "./PlatformBadges";
import SearchResultsBadge from "./SearchResultsBadge";
import UpdateAvailableBadge from "./UpdateAvailableBadge";
import PlayTimerButton from "./PlayTimerButton";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HardwareCardBadge } from "./HardwareCheck";
import { useAchievementProgress } from "@/hooks/use-achievement-progress";
import { mapGameToInsertGame, isDiscoveryId, parseReleaseDate } from "@/lib/utils";
import { apiRequest, ApiError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import LazyModalFallback from "./LazyModalFallback";
import { getReleaseStatus } from "@/lib/game-utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { startHoverPreview, stopHoverPreview } from "@/lib/hover-preview";
import { Link } from "wouter";
import { useGameDetailsLink } from "@/hooks/use-game-details-link";

// ⚡ Bolt: Lazy load heavy modal components to reduce initial bundle size.
// These are only needed when the user interacts with the card.
const GameDownloadDialog = lazy(() => import("./GameDownloadDialog"));

interface GameCardProps {
  game: Game;
  onStatusChange?: ((gameId: string, newStatus: GameStatus) => void) | undefined;
  onViewDetails?: ((gameId: string) => void) | undefined;
  onTrackGame?: ((game: Game) => void) | undefined;
  onToggleHidden?: ((gameId: string, hidden: boolean) => void) | undefined;
  isDiscovery?: boolean;
  /** Discover platform filter; that platform is listed first in the cover badges. */
  highlightPlatform?: string | undefined;
  downloadSummary?: DownloadSummary | undefined;
}

// ⚡ Bolt: Using React.memo to prevent unnecessary re-renders of the GameCard
// when parent components update but this card's props remain unchanged.
// This is particularly effective in grids or lists where many cards are rendered.
const GameCard = ({
  game,
  onStatusChange,
  onViewDetails,
  onTrackGame,
  onToggleHidden,
  isDiscovery = false,
  highlightPlatform,
  downloadSummary,
}: GameCardProps) => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [downloadOpen, setDownloadOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const releaseStatus = getReleaseStatus(game);
  const isMobile = useIsMobile();
  const { data: achievementData } = useAchievementProgress(!isDiscovery);
  const achievements = achievementData?.progress?.find((p) => p.gameId === game.id);

  // Keep track of the resolved game object (either original or newly added)
  const [resolvedGame, setResolvedGame] = useState<Game>(game);

  // Update resolved game if props change
  useEffect(() => {
    setResolvedGame(game);
  }, [game]);

  // For auto-adding games when downloading from Discovery
  const addGameMutation = useMutation<Game, Error, Game>({
    mutationFn: async (game: Game) => {
      const gameData = mapGameToInsertGame(game);

      try {
        const response = await apiRequest("POST", "/api/games", {
          ...gameData,
          status: "wanted",
        });
        return response.json() as Promise<Game>;
      } catch (error) {
        // Handle 409 Conflict (already in library)
        if (error instanceof ApiError && error.status === 409) {
          const data = error.data as Record<string, unknown>;
          if (data?.game) {
            return data.game as Game;
          }
          // Fallback if data format is unexpected but we know it's a 409
          return game;
        }
        throw error;
      }
    },
    onSuccess: (newGame) => {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      setResolvedGame(newGame);
    },
  });

  const details = useGameDetailsLink(resolvedGame);
  const handleDetailsClick = (event?: React.MouseEvent) => {
    onViewDetails?.(game.id);
    details.openDetails(event);
  };

  const handleDownloadClick = async () => {
    console.warn(`Download triggered for game: ${resolvedGame.title}`);

    // If it's a discovery game (temporary ID), add it to library first
    if (isDiscoveryId(resolvedGame.id)) {
      try {
        const gameInLibrary = await addGameMutation.mutateAsync(resolvedGame);
        // Note: resolvedGame is updated in onSuccess, but we use gameInLibrary here
        // to be absolutely sure we have the latest version for the dialog
        setResolvedGame(gameInLibrary);
        setDownloadOpen(true);
      } catch {
        toast({
          description: "Failed to add game to library before downloading",
          variant: "destructive",
        });
      }
    } else {
      setDownloadOpen(true);
    }
  };

  useEffect(() => () => stopHoverPreview(game.id), [game.id]);

  const handleToggleHidden = () => {
    onToggleHidden?.(game.id, !game.hidden);
  };

  const { year: releaseYear, fullDate: releaseFullDate } = parseReleaseDate(game.releaseDate);
  const mobileActionButtonClass = "h-9 w-9";

  return (
    <Card
      ref={cardRef}
      onClick={(event) => {
        stopHoverPreview();
        handleDetailsClick(event);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") startHoverPreview(resolvedGame);
      }}
      onPointerLeave={() => stopHoverPreview(resolvedGame.id)}
      onAuxClick={details.onAuxClick}
      className={`group hover-elevate transition-all duration-200 mx-auto min-w-0 w-full max-w-full cursor-pointer flex flex-col h-full overflow-hidden sm:max-w-[225px] ${game.hidden ? "opacity-60 grayscale" : ""}`}
      data-testid={`card-game-${game.id}`}
      aria-label={`View details for ${game.title}`}
    >
      <div className="relative">
        {/* ⚡ Bolt: Lazy loading images prevents fetching all game covers upfront,
            improving initial page load speed, especially on pages with many carousels. */}
        <img
          src={coverSrc(game.coverUrl)}
          alt={`${game.title} cover`}
          className="thumbnail-image rounded-t-md"
          loading="lazy"
          data-testid={`img-cover-${game.id}`}
        />
        <DownloadIndicator summary={downloadSummary} />
        {isDiscovery && (
          <PlatformBadges
            platforms={game.platforms}
            highlight={highlightPlatform}
            gameId={game.id}
          />
        )}
        <div className="absolute right-1.5 top-1.5 flex max-w-[calc(100%-0.75rem)] flex-col items-end gap-1 sm:right-2 sm:top-2">
          {!isDiscovery && game.status && <StatusBadge status={game.status} />}
          {!isDiscovery && <HardwareCardBadge game={game} />}
          {game.earlyAccess && (
            <Badge className="text-xs bg-amber-500 border-amber-600 text-white">Early Access</Badge>
          )}
          {game.status === "wanted" && (
            <Badge
              variant={releaseStatus.variant}
              className={`max-w-full truncate text-[10px] sm:text-xs ${releaseStatus.className || ""}`}
            >
              {releaseStatus.label}
            </Badge>
          )}
          {game.hidden && (
            <Badge variant="secondary" className="text-xs bg-gray-500 text-white">
              Hidden
            </Badge>
          )}
        </div>
        {!isDiscovery && (
          <div
            className={`absolute left-1.5 top-1.5 z-10 transition-opacity duration-200 sm:left-2 sm:top-2 ${
              isMobile
                ? "opacity-100"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
            }`}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="secondary"
                  className="h-9 w-9 bg-background/80 backdrop-blur-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleHidden();
                  }}
                  aria-label={game.hidden ? `Unhide ${game.title}` : `Hide ${game.title}`}
                  data-testid={`button-toggle-hidden-${game.id}`}
                >
                  {game.hidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>{game.hidden ? "Unhide Game" : "Hide Game"}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}
        <UpdateAvailableBadge visible={game.updateSearchResultsAvailable ?? false} />
        <SearchResultsBadge
          visible={(game.searchResultsAvailable ?? false) && !game.updateSearchResultsAvailable}
        />
        {!isMobile && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 rounded-t-md bg-black/60 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
            {isDiscovery && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="default"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDownloadClick();
                    }}
                    disabled={addGameMutation.isPending}
                    aria-label={`Download ${game.title}`}
                    data-testid={`button-download-${game.id}`}
                  >
                    {addGameMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Download</p>
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <CardContent className="flex min-w-0 flex-1 flex-col p-2 sm:p-3">
        <h3
          className="mb-1.5 line-clamp-2 text-xs font-semibold leading-4 sm:mb-2 sm:text-sm sm:leading-5"
          data-testid={`text-title-${game.id}`}
        >
          <Link
            href={details.path}
            state={{ game: resolvedGame }}
            onClick={(e) => {
              e.stopPropagation();
              onViewDetails?.(game.id);
            }}
            className="hover:underline focus-visible:underline"
          >
            {game.title}
          </Link>
        </h3>
        <div className="mb-2 flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground sm:gap-2 sm:text-xs">
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className="flex items-center gap-1"
                role="img"
                aria-label={`IGDB rating for ${game.title}: ${game.rating ? game.rating + " out of 10" : "Not rated"}`}
              >
                <Star className="w-3 h-3 text-accent" aria-hidden="true" />
                <span data-testid={`text-rating-${game.id}`}>
                  {game.rating ? `${game.rating}/10` : "N/A"}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>IGDB score</p>
            </TooltipContent>
          </Tooltip>
          {!isDiscovery && game.userRating !== null && game.userRating !== undefined && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className="flex items-center gap-1"
                  role="img"
                  aria-label={`My rating for ${game.title}: ${game.userRating} out of 10`}
                >
                  <Star className="w-3 h-3 fill-primary text-primary" aria-hidden="true" />
                  <span data-testid={`text-user-rating-${game.id}`}>{game.userRating}/10</span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p>My rating</p>
              </TooltipContent>
            </Tooltip>
          )}
          {!isDiscovery && achievements && achievements.total > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className="flex items-center gap-1"
                  role="img"
                  aria-label={`Achievements for ${game.title}: ${achievements.unlocked} of ${achievements.total} unlocked`}
                >
                  <Trophy className="w-3 h-3 text-amber-500" aria-hidden="true" />
                  <span data-testid={`text-achievements-${game.id}`}>
                    {Math.round((achievements.unlocked / achievements.total) * 100)}%
                  </span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p>
                  Achievements: {achievements.unlocked}/{achievements.total}
                </p>
              </TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className="flex items-center gap-1"
                role="img"
                aria-label={`Release Date for ${game.title}: ${releaseYear}`}
              >
                <Calendar className="w-3 h-3" aria-hidden="true" />
                <span data-testid={`text-release-${game.id}`}>{releaseYear}</span>
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>{releaseFullDate ?? "Release Date"}</p>
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="mb-3 flex-1 content-start">
          <TagList
            items={game.genres ?? []}
            variant="secondary"
            maxVisible={isMobile ? 1 : 2}
            getTestId={(g) => `tag-genre-${g.toLowerCase()}`}
            emptyText="No genres"
            className="gap-1"
          />
        </div>
        {isMobile && isDiscovery && (
          <div
            className="mb-3 flex flex-wrap items-center gap-2"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
            }}
            role="toolbar"
            aria-label={`Actions for ${game.title}`}
            tabIndex={0}
          >
            <Button
              size="icon"
              variant="default"
              className={mobileActionButtonClass}
              onClick={() => void handleDownloadClick()}
              disabled={addGameMutation.isPending}
              aria-label={`Download ${game.title}`}
              data-testid={`button-download-${game.id}`}
            >
              {addGameMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
            </Button>
          </div>
        )}
        <div className="mt-auto">
          {isDiscovery ? (
            <Button
              variant="default"
              size="sm"
              className="h-10 w-full sm:h-9"
              onClick={(e) => {
                e.stopPropagation();
                onTrackGame?.(game);
              }}
              disabled={addGameMutation.isPending}
              data-testid={`button-track-${game.id}`}
              aria-label={`Track ${game.title}`}
            >
              {addGameMutation.isPending ? (
                <>
                  <Loader2 className="h-3 w-3 mr-2 animate-spin" />
                  Tracking...
                </>
              ) : (
                "Track Game"
              )}
            </Button>
          ) : (
            <div className="space-y-2">
              {game.status === "playing" && (
                <PlayTimerButton gameId={game.id} gameTitle={game.title} variant="full" />
              )}
              <StatusPicker
                currentStatus={game.status as GameStatus}
                onStatusChange={(newStatus) => onStatusChange?.(game.id, newStatus)}
                gameTitle={game.title}
                data-testid={`button-status-${game.id}`}
                compact={isMobile}
                triggerClassName="w-full"
              />
            </div>
          )}
        </div>
      </CardContent>

      {/* ⚡ Bolt: Conditionally render modals only when they are active.
          This prevents rendering hundreds of hidden, complex components on pages
          with many game cards, significantly improving initial render performance
          and reducing memory usage. */}

      {downloadOpen && (
        <Suspense fallback={<LazyModalFallback message="Loading download dialog..." />}>
          <GameDownloadDialog
            game={resolvedGame}
            open={downloadOpen}
            onOpenChange={setDownloadOpen}
          />
        </Suspense>
      )}
    </Card>
  );
};

export default memo(GameCard);

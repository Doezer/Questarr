import { restoredListState, saveListState } from "@/lib/in-app-history";
import { useState, useCallback, useEffect, useMemo } from "react";
import { useDebounce } from "@/hooks/use-debounce";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Settings2, AlertCircle } from "lucide-react";
import GameCarouselSection from "@/components/GameCarouselSection";
import { Skeleton } from "@/components/ui/skeleton";
import { visibleIgdbPlatforms } from "@shared/platforms";
import { useHiddenMutation } from "@/hooks/use-hidden-mutation";
import { useToast } from "@/hooks/use-toast";
import { mapGameToInsertGame } from "@/lib/utils";
import { apiRequest } from "@/lib/queryClient";
import { addDiscoveryGameToLibrary, hideDiscoveryGame } from "@/lib/discover-hidden-mutation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import DiscoverSettingsModal from "@/components/DiscoverSettingsModal";
import { Link } from "wouter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import RssFeedList from "@/components/RssFeedList";
import RssSettings from "@/components/RssSettings";
import { Rss } from "lucide-react";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";
import { ACQUIRED_GAME_STATUSES, type Game, type Config, type UserSettings } from "@shared/schema";
import { type GameStatus } from "@/components/StatusBadge";
import type { Recommendation } from "@shared/recommendations";
import { primaryRecommendationReason } from "@/lib/recommendation-reasons";
import DiscoverQuiz from "@/components/DiscoverQuiz";
import DiscoverHero from "@/components/DiscoverHero";
import DiscoverJumpBar, { scrollToSection, type JumpTarget } from "@/components/DiscoverJumpBar";
import LinuxFilterSelect from "@/components/LinuxFilterSelect";
import { matchesLinuxFilter, type LinuxFilterMode } from "@shared/linux-support";

type RecommendedGame = Game & { recommendation?: Recommendation };

// The recommendations row lives under the "/api/games" key prefix, so every library mutation that
// invalidates ["/api/games"] also refreshes it.
const RECOMMENDATIONS_QUERY_KEY = ["/api/games", "recommendations"] as const;

/** Cached carousels holding discovery games: the IGDB lists and the recommendations row. */
function isDiscoveryGamesQuery(queryKey: readonly unknown[]): boolean {
  const [first, second] = queryKey;
  return (
    (typeof first === "string" && first.startsWith("/api/igdb/")) ||
    (first === RECOMMENDATIONS_QUERY_KEY[0] && second === RECOMMENDATIONS_QUERY_KEY[1])
  );
}

const EMPTY_GAMES: Game[] = [];

interface Genre {
  id: number;
  name: string;
}

interface Platform {
  id: number;
  name: string;
}

// Default genres used as fallback when API fails or returns empty
// These are common game genres that provide a good starting point
const DEFAULT_GENRES: Genre[] = [
  { id: 1, name: "Action" },
  { id: 2, name: "Adventure" },
  { id: 3, name: "RPG" },
  { id: 4, name: "Strategy" },
  { id: 5, name: "Shooter" },
  { id: 6, name: "Puzzle" },
  { id: 7, name: "Racing" },
  { id: 8, name: "Sports" },
  { id: 9, name: "Simulation" },
  { id: 10, name: "Fighting" },
];

/** Select value for "no platform filter" (an empty string is not a valid item value). */
const ALL_PLATFORMS = "__all__";

// Default platforms used as fallback when API fails or returns empty
// These represent the major gaming platforms
const DEFAULT_PLATFORMS: Platform[] = [
  { id: 1, name: "PC" },
  { id: 2, name: "PlayStation" },
  { id: 3, name: "Xbox" },
  { id: 4, name: "Nintendo" },
];

// Cache duration for relatively static data (1 hour)
const STATIC_DATA_STALE_TIME = 1000 * 60 * 60;

// Client-side stale time for discovery carousel sections.
// Aligned to the server-side Cache-Control max-age (3600s = 1 hour) so refetches
// don't happen before the server cache can serve fresh data.
const DISCOVERY_STALE_TIME = STATIC_DATA_STALE_TIME;

// 🎨 Palette: Custom SelectTrigger that shows a loading spinner.
const SelectTriggerWithSpinner = ({
  loading,
  children,
  ...props
}: React.ComponentProps<typeof SelectTrigger> & { loading: boolean }) => {
  return (
    <SelectTrigger {...props}>
      {children}
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
    </SelectTrigger>
  );
};

export default function DiscoverPage() {
  // Coming back from a game page with Back restores the carousel the game was opened from.
  const [restored] = useState(() =>
    restoredListState<{ genre: string; platform: string }>("discover")
  );
  // "" = every platform. Narrows the main rows, remembered between visits.
  const [platformFilter, setPlatformFilter] = useLocalStorageState<string>("discoverPlatform", "");
  const [selectedGenre, setSelectedGenre] = useState<string>(restored?.genre ?? "Adventure");
  const [selectedPlatform, setSelectedPlatform] = useState<string>(
    restored?.platform ?? (platformFilter || "PC")
  );
  useEffect(() => {
    saveListState("discover", { genre: selectedGenre, platform: selectedPlatform });
  }, [selectedGenre, selectedPlatform]);
  const [showSettings, setShowSettings] = useState(false);
  const [hideOwned, setHideOwned] = useLocalStorageState("discoverHideOwned", false);
  const [hideWanted, setHideWanted] = useLocalStorageState("discoverHideWanted", false);
  // "year": the best games of the current year; "all": the all-time list.
  const [topMode, setTopMode] = useLocalStorageState<string>("discoverTopMode", "year");
  const [birthYear, setBirthYear] = useLocalStorageState("discoverBirthYear", 0);
  const currentYear = new Date().getFullYear();
  const [linuxFilter, setLinuxFilter] = useLocalStorageState<LinuxFilterMode>(
    "discoverLinuxFilter",
    "all"
  );

  // ⚡ Bolt: Using the useDebounce hook to limit the frequency of API calls
  const debouncedGenre = useDebounce(selectedGenre, 300);
  const debouncedPlatform = useDebounce(selectedPlatform, 300);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: config, isError: configError } = useQuery<Config>({
    queryKey: ["/api/config"],
  });

  const { data: userSettings } = useQuery<UserSettings>({
    queryKey: ["/api/settings"],
  });

  // Fetch local games to filter hidden ones
  const { data: localGames = EMPTY_GAMES } = useQuery<Game[]>({
    // Same key as Library and Stats with hidden games shown: it sits under
    // ["/api/games"], so every game mutation's invalidation refreshes it.
    queryKey: ["/api/games", "", true], // We need all games to know which are hidden
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/games?includeHidden=true");
      return response.json();
    },
    enabled: !!config?.igdb.configured,
  });

  // ⚡ Bolt: Consolidate multiple O(N) array traversals into a single pass
  const {
    hiddenIgdbIds,
    ownedIgdbIds,
    wantedIgdbIds,
    igdbToLocalIdMap,
    hiddenGames,
    linuxCompatByIgdbId,
  } = useMemo(() => {
    const hidden = new Set<number>();
    const owned = new Set<number>();
    const wanted = new Set<number>();
    const idMap = new Map<number, string>();
    const hiddenList: Game[] = [];
    // Stored ProtonDB / Steam Deck data of tracked games; Discover results carry none.
    const compat = new Map<number, { protonTier: string | null; deckStatus: string | null }>();

    for (const g of localGames) {
      if (g.hidden) hiddenList.push(g);

      if (!g.igdbId) continue;

      idMap.set(g.igdbId, g.id);
      if (g.protonTier || g.deckStatus) {
        compat.set(g.igdbId, { protonTier: g.protonTier, deckStatus: g.deckStatus });
      }

      if (g.hidden) hidden.add(g.igdbId);
      if (
        g.status === "downloading" ||
        (ACQUIRED_GAME_STATUSES as readonly string[]).includes(g.status)
      ) {
        owned.add(g.igdbId);
      }
      if (g.status === "wanted" && !g.hidden) wanted.add(g.igdbId);
    }

    return {
      hiddenIgdbIds: hidden,
      ownedIgdbIds: owned,
      wantedIgdbIds: wanted,
      igdbToLocalIdMap: idMap,
      hiddenGames: hiddenList,
      linuxCompatByIgdbId: compat,
    };
  }, [localGames]);

  // Carousels cache their already-filtered lists, so their keys carry what the
  // filter depends on: tracking, hiding or changing a game's status refetches them.
  // The IDs themselves, not counts, so a swap that keeps a count still re-keys.
  const carouselFilterKey = useMemo(() => {
    const signature = (ids: Set<number>) => [...ids].sort((a, b) => a - b).join(",");
    return [
      signature(hiddenIgdbIds),
      hideOwned ? signature(ownedIgdbIds) : "owned-shown",
      hideWanted ? signature(wantedIgdbIds) : "wanted-shown",
      ...(linuxFilter === "all"
        ? []
        : [
            `linux-${linuxFilter}`,
            [...linuxCompatByIgdbId]
              .sort(([a], [b]) => a - b)
              .map(([id, c]) => `${id}:${c.protonTier ?? ""}:${c.deckStatus ?? ""}`)
              .join(","),
          ]),
    ];
  }, [
    hiddenIgdbIds,
    ownedIgdbIds,
    wantedIgdbIds,
    hideOwned,
    hideWanted,
    linuxFilter,
    linuxCompatByIgdbId,
  ]);

  const filterGames = useCallback(
    (games: Game[]) => {
      return games.filter((g: Game) => {
        const stored = g.igdbId ? linuxCompatByIgdbId.get(g.igdbId) : undefined;
        if (!matchesLinuxFilter(stored ? { ...g, ...stored } : g, linuxFilter)) return false;

        if (!g.igdbId) return true;

        if (hiddenIgdbIds.has(g.igdbId)) return false;

        if (hideOwned && ownedIgdbIds.has(g.igdbId)) return false;

        if (hideWanted && wantedIgdbIds.has(g.igdbId)) return false;

        return true;
      });
    },

    [
      hiddenIgdbIds,
      ownedIgdbIds,
      wantedIgdbIds,
      hideOwned,
      hideWanted,
      linuxFilter,
      linuxCompatByIgdbId,
    ]
  );

  // Fetch available genres with caching and error handling

  const {
    data: genres = [],

    isError: genresError,
    isSuccess: genresLoaded,

    isFetching: isFetchingGenres,
  } = useQuery<Genre[]>({
    queryKey: ["/api/igdb/genres"],

    queryFn: async () => {
      const response = await apiRequest("GET", "/api/igdb/genres");

      return response.json();
    },

    staleTime: STATIC_DATA_STALE_TIME,

    retry: 2,
    enabled: !!config?.igdb.configured,
  });

  // Fetch available platforms with caching and error handling

  const {
    data: platforms = [],

    isError: platformsError,
    isSuccess: platformsLoaded,

    isFetching: isFetchingPlatforms,
  } = useQuery<Platform[]>({
    queryKey: ["/api/igdb/platforms"],

    queryFn: async () => {
      const response = await apiRequest("GET", "/api/igdb/platforms");

      return response.json();
    },

    staleTime: STATIC_DATA_STALE_TIME,

    retry: 2,
    enabled: !!config?.igdb.configured,
  });

  // The lists are "settled" once loaded or failed; before that only the defaults are known.
  const genresSettled = genresLoaded || genresError;
  // A failed config request with nothing cached, or an unconfigured IGDB, never starts the catalog
  // query, so those also count as settled; otherwise a remembered filter would leave the rows on skeletons.
  const platformsSettled =
    platformsLoaded ||
    platformsError ||
    (configError && !config) ||
    (!!config && !config.igdb.configured);

  // Handle errors with toast notifications

  useEffect(() => {
    if (genresError) {
      toast({
        description: "Failed to load genres, using defaults",

        variant: "destructive",
      });
    }
  }, [genresError, toast]);

  useEffect(() => {
    if (platformsError) {
      toast({
        description:
          platforms.length > 0
            ? "Failed to refresh platforms, using the last loaded list"
            : platformFilter
              ? "Failed to load platforms, so the platform filter is off for now"
              : "Failed to load platforms, using defaults",

        variant: "destructive",
      });
    }
  }, [platformsError, platformFilter, platforms.length, toast]);

  // Track game mutation (for Discovery games)

  // The Platforms setting narrows this dropdown the same way it governs the
  // Library and download-dialog selectors. Kept above the IGDB-not-configured
  // early return so hook order stays stable.
  const allPlatforms = useMemo<Platform[]>(
    () => (platforms.length > 0 ? platforms : DEFAULT_PLATFORMS),
    [platforms]
  );
  const displayPlatforms = useMemo<Platform[]>(() => {
    const selectedIds = userSettings?.importPlatformIds;
    const visible = visibleIgdbPlatforms(allPlatforms, selectedIds);
    // An empty selection means "no restriction" (fall back to every platform).
    // A non-empty selection with zero overlap is a genuine result, not a
    // loading artifact -- returning it (rather than falling back) keeps this
    // in sync with the Library filter's identical distinction.
    return Array.isArray(selectedIds) && selectedIds.length > 0 ? visible : allPlatforms;
  }, [allPlatforms, userSettings?.importPlatformIds]);

  // `selectedPlatform` defaults to "PC", which the Platforms setting may not
  // include. Snap it to a listed platform so the dropdown and the carousel
  // below it never disagree about which platform is being browsed.
  useEffect(() => {
    if (config && !config.igdb.configured) return;
    // Until the real list (or its failure) is known, `displayPlatforms` is only the fallback and
    // would reject a platform restored from before a visit to a game page.
    if (!platformsSettled) return;
    if (displayPlatforms.length === 0) return;
    if (displayPlatforms.some((p) => p.name === selectedPlatform)) return;
    setSelectedPlatform(displayPlatforms[0]!.name);
  }, [config, platformsSettled, displayPlatforms, selectedPlatform]);

  // A remembered platform the Platforms setting no longer lists must not keep filtering the rows.
  // The fallback list has no exact IGDB names, so the filter needs the real list.
  const activePlatform =
    platformFilter &&
    platforms.length > 0 &&
    displayPlatforms.some((p) => p.name === platformFilter)
      ? platformFilter
      : "";
  const platformParam = activePlatform ? `&platform=${encodeURIComponent(activePlatform)}` : "";

  const trackGameMutation = useMutation({
    mutationFn: async (game: Game) => {
      const gameData = mapGameToInsertGame(game);

      const response = await apiRequest("POST", "/api/games", {
        ...gameData,

        status: "wanted",
      });

      return response.json();
    },

    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });

      toast({ description: "Game added to watchlist!" });
    },

    onError: (error: Error) => {
      const errorMessage = error.message || String(error);

      if (errorMessage.includes("409") || errorMessage.includes("already in collection")) {
        toast({
          description: "Game is already in your collection",

          variant: "default",
        });
      } else {
        toast({
          description: "Failed to track game",

          variant: "destructive",
        });
      }
    },
  });

  // Hide game mutation

  const hideGameMutation = useHiddenMutation<Game>({
    mutationFn: async (game: Game) => {
      const localId = game.igdbId ? igdbToLocalIdMap.get(game.igdbId) : undefined;
      return hideDiscoveryGame(game, localId);
    },
    hiddenSuccessMessage: "Game hidden from discovery",
    unhiddenSuccessMessage: "Game unhidden",
    errorMessage: "Failed to hide game",
  });

  // Add game mutation (for status changes on Discovery games)

  const addGameMutation = useMutation({
    mutationFn: async ({
      game,

      status,

      localId,
    }: {
      game: Game;

      status: GameStatus;

      localId?: string | undefined;
    }) => {
      if (localId) {
        // Update existing game status

        const response = await apiRequest("PATCH", `/api/games/${localId}/status`, {
          status,
        });

        return response.json();
      } else {
        // Add new game with status. If it is already in the library (the
        // local list was stale), update that row's status instead.
        const added = await addDiscoveryGameToLibrary(game, status);
        if (added.status === status) return added;
        const response = await apiRequest("PATCH", `/api/games/${added.id}/status`, { status });
        return response.json();
      }
    },

    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });

      toast({ description: "Game added to collection successfully" });
    },

    onError: () => {
      toast({
        description: "Failed to add game to collection",

        variant: "destructive",
      });
    },
  });

  // ⚡ Bolt: Using useCallback to memoize event handlers, preventing unnecessary

  // re-renders in child components like `GameCard` that rely on stable function

  // references for their `React.memo` optimization.

  const handleStatusChange = useCallback(
    (gameId: string, newStatus: GameStatus) => {
      // Find game object in queries

      const findGameInQueries = (): Game | undefined => {
        // Search in all cached query data

        const allQueries = queryClient.getQueriesData<Game[]>({
          predicate: (query) => {
            return isDiscoveryGamesQuery(query.queryKey);
          },
        });

        for (const [, data] of allQueries) {
          const game = data?.find((g) => g.id === gameId);

          if (game) return game;
        }

        return undefined;
      };

      const game = findGameInQueries();

      if (game) {
        const localId = game.igdbId ? igdbToLocalIdMap.get(game.igdbId) : undefined;

        addGameMutation.mutate({ game, status: newStatus, localId });
      }
    },

    [queryClient, addGameMutation, igdbToLocalIdMap]
  );

  const handleTrackGame = useCallback(
    (game: Game) => {
      trackGameMutation.mutate(game);
    },

    [trackGameMutation]
  );

  const handleToggleHidden = useCallback(
    (gameId: string, hidden: boolean) => {
      // We only support hiding from discovery page for now via the card button

      // Unhiding is done via settings

      if (hidden) {
        const findGameInQueries = (): Game | undefined => {
          // Search in all cached query data

          const allQueries = queryClient.getQueriesData<Game[]>({
            predicate: (query) => isDiscoveryGamesQuery(query.queryKey),
          });

          for (const [, data] of allQueries) {
            const game = data?.find((g) => g.id === gameId);

            if (game) return game;
          }

          return undefined;
        };

        const game = findGameInQueries();

        if (game) {
          hideGameMutation.mutate(game);
        }
      }
    },

    [queryClient, hideGameMutation]
  );

  // ⚡ Bolt: Memoizing fetch functions with `useCallback` ensures they have stable
  // references across re-renders. This is critical for preventing child components
  // like `GameCarouselSection` from re-rendering unnecessarily when they are
  // wrapped in `React.memo` and receive these functions as props.
  const fetchPopularGames = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest("GET", `/api/igdb/popular?limit=20${platformParam}`);
    const games = await response.json();
    return filterGames(games);
  }, [filterGames, platformParam]);

  const fetchTopOfYear = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest(
      "GET",
      `/api/igdb/top-year/${currentYear}?limit=20${platformParam}`
    );
    const games = await response.json();
    return filterGames(games);
  }, [currentYear, filterGames, platformParam]);

  const fetchBirthYearGames = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest(
      "GET",
      `/api/igdb/top-year/${birthYear}?limit=20${platformParam}`
    );
    const games = await response.json();
    return filterGames(games);
  }, [birthYear, filterGames, platformParam]);

  const fetchRecommendedGames = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest("GET", "/api/games/recommendations?limit=20");
    const games = await response.json();
    return filterGames(games);
  }, [filterGames]);

  const renderRecommendationCaption = useCallback((game: Game) => {
    const reason = primaryRecommendationReason((game as RecommendedGame).recommendation);
    return reason ? (
      <p
        className="mt-1 line-clamp-2 text-xs text-muted-foreground"
        data-testid={`recommendation-reason-${game.id}`}
      >
        {reason}
      </p>
    ) : null;
  }, []);

  const fetchRecentGames = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest("GET", `/api/igdb/recent?limit=20${platformParam}`);
    const games = await response.json();
    return filterGames(games);
  }, [filterGames, platformParam]);

  const fetchUpcomingGames = useCallback(async (): Promise<Game[]> => {
    const response = await apiRequest("GET", `/api/igdb/upcoming?limit=20${platformParam}`);
    const games = await response.json();
    return filterGames(games);
  }, [filterGames, platformParam]);

  const fetchGamesByGenre = useCallback(async (): Promise<Game[]> => {
    // Validate selectedGenre against known genres before making API call
    // While the real list is still loading, defer to the server rather than caching an empty
    // result for a genre the fallback list does not know.
    const validGenres: Genre[] = genres.length > 0 ? genres : DEFAULT_GENRES;
    const isValidGenre = validGenres.some((g: Genre) => g.name === debouncedGenre);
    if (genresSettled && !isValidGenre) {
      // This case should ideally not be hit if UI is synced with state
      return []; // Return empty instead of throwing to prevent crash
    }

    const response = await apiRequest(
      "GET",
      `/api/igdb/genre/${encodeURIComponent(debouncedGenre)}?limit=20${platformParam}`
    );
    const games = await response.json();
    return filterGames(games);
  }, [debouncedGenre, genres, genresSettled, filterGames, platformParam]);

  const fetchGamesByPlatform = useCallback(async (): Promise<Game[]> => {
    // Validate selectedPlatform against the platforms the Platforms setting
    // leaves visible, so a stale selection cannot fetch an excluded platform.
    const validPlatforms: Platform[] = displayPlatforms;
    const isValidPlatform = validPlatforms.some((p: Platform) => p.name === debouncedPlatform);
    if (platformsSettled && !isValidPlatform) {
      // This case should ideally not be hit if UI is synced with state
      return []; // Return empty instead of throwing to prevent crash
    }

    const response = await apiRequest(
      "GET",
      `/api/igdb/platform/${encodeURIComponent(debouncedPlatform)}?limit=20`
    );
    const games = await response.json();
    return filterGames(games);
  }, [debouncedPlatform, displayPlatforms, platformsSettled, filterGames]);

  // Shares the recommendations row's cache entry, so the hero costs no extra request.
  const { data: heroRows } = useQuery<Game[]>({
    queryKey: [...RECOMMENDATIONS_QUERY_KEY, ...carouselFilterKey],
    queryFn: fetchRecommendedGames,
    staleTime: DISCOVERY_STALE_TIME,
    enabled: !config || config.igdb.configured,
  });
  const heroGame = heroRows?.[0] as RecommendedGame | undefined;

  const jumpTargets = useMemo<JumpTarget[]>(
    () => [
      ...(heroRows && heroRows.length > 0 ? [{ id: "discover-for-you", label: "For you" }] : []),
      { id: "discover-top", label: topMode === "all" ? "All time" : `Top of ${currentYear}` },
      ...(birthYear > 0 ? [{ id: "discover-birth-row", label: String(birthYear) }] : []),
      { id: "discover-recent", label: "Recent" },
      { id: "discover-soon", label: "Coming soon" },
      { id: "discover-quiz", label: "Quiz" },
      { id: "discover-genre", label: "By genre" },
      ...(displayPlatforms.length > 0 ? [{ id: "discover-platform", label: "By platform" }] : []),
    ],
    [heroRows, topMode, currentYear, birthYear, displayPlatforms.length]
  );

  // A remembered platform filter waits for the platform catalog (the server needs exact IGDB
  // names), so rows don't flash unfiltered games first.
  const rowsPending = Boolean(platformFilter) && !platformsSettled;
  const rowsPlaceholder = (
    <div className="space-y-3" data-testid="discover-rows-pending" aria-busy="true">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-48 w-full" />
    </div>
  );

  if (config && !config.igdb.configured) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-4">
        <div className="bg-muted p-4 rounded-full">
          <AlertCircle className="h-12 w-12 text-muted-foreground" />
        </div>
        <h2 className="text-2xl font-bold">IGDB Configuration Required</h2>
        <p className="text-muted-foreground max-w-md">
          To discover and browse games, you need to configure your IGDB credentials in the settings.
        </p>
        <Link href="/settings">
          <Button>Go to Settings</Button>
        </Link>
      </div>
    );
  }

  const displayGenres: Genre[] = genres.length > 0 ? genres : DEFAULT_GENRES;

  return (
    <div className="h-full w-full overflow-x-hidden overflow-y-auto" data-testid="discover-page">
      <div className="p-6 space-y-8 max-w-full">
        <Tabs defaultValue="igdb" className="space-y-6">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Discover</h1>
              <p className="hidden text-muted-foreground text-sm mt-0.5 sm:block">
                Explore popular games, new releases, and find your next adventure
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <TabsList>
                <TabsTrigger value="igdb">IGDB</TabsTrigger>
                <TabsTrigger value="rss" className="gap-2">
                  <Rss className="h-4 w-4" /> RSS
                </TabsTrigger>
              </TabsList>
            </div>
          </div>

          <TabsContent value="igdb" className="space-y-8">
            <div className="-mt-4 flex flex-wrap items-center gap-2 sm:justify-end">
              {platforms.length > 0 && (
                <Select
                  value={activePlatform || ALL_PLATFORMS}
                  onValueChange={(v) => {
                    // Picking a platform also points "By platform" at it. Doing it here, not in an
                    // effect, keeps a "By platform" choice restored after Back from a game page.
                    const next = v === ALL_PLATFORMS ? "" : v;
                    setPlatformFilter(next);
                    if (next) setSelectedPlatform(next);
                  }}
                >
                  <SelectTriggerWithSpinner
                    className="h-9 w-auto max-w-[14rem] gap-2"
                    aria-label="Platform filter"
                    data-testid="select-platform-filter"
                    loading={isFetchingPlatforms}
                  >
                    <SelectValue />
                  </SelectTriggerWithSpinner>
                  <SelectContent>
                    <SelectItem value={ALL_PLATFORMS}>All platforms</SelectItem>
                    {displayPlatforms.map((platform: Platform) => (
                      <SelectItem key={platform.id} value={platform.name}>
                        {platform.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <LinuxFilterSelect
                value={linuxFilter}
                onChange={setLinuxFilter}
                className="h-9 w-auto gap-2"
              />
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 gap-2 sm:min-h-9"
                onClick={() => setShowSettings(true)}
                aria-label="Discovery settings"
              >
                <Settings2 className="h-4 w-4" />
                Discovery Settings
              </Button>
            </div>

            <DiscoverJumpBar targets={jumpTargets} />

            <DiscoverSettingsModal
              open={showSettings}
              onOpenChange={setShowSettings}
              hiddenGames={hiddenGames}
              hideOwned={hideOwned}
              onHideOwnedChange={setHideOwned}
              hideWanted={hideWanted}
              onHideWantedChange={setHideWanted}
              birthYear={birthYear}
              onBirthYearChange={setBirthYear}
            />

            <div className="grid gap-4 lg:grid-cols-3">
              {heroGame && (
                <div className="lg:col-span-2">
                  <DiscoverHero
                    game={heroGame}
                    reason={primaryRecommendationReason(heroGame.recommendation)}
                    onTrackGame={handleTrackGame}
                    onSeeMore={() => scrollToSection("discover-for-you")}
                  />
                </div>
              )}
              <div
                className={
                  heroGame ? "flex flex-col gap-4" : "grid gap-4 sm:grid-cols-2 lg:col-span-3"
                }
              >
                <section
                  aria-labelledby="discover-quiz-card-title"
                  className="flex flex-1 flex-col justify-between gap-3 rounded-xl border bg-card p-4"
                  data-testid="discover-quiz-card"
                >
                  <div>
                    <h2 id="discover-quiz-card-title" className="font-semibold">
                      Not sure what to play?
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Four quick questions: genre, mood, how you play, era.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    className="min-h-11 w-fit sm:min-h-9"
                    onClick={() => scrollToSection("discover-quiz")}
                  >
                    Take the quiz
                  </Button>
                </section>
                <section
                  aria-labelledby="discover-birth-title"
                  className="flex flex-1 flex-col justify-between gap-3 rounded-xl border bg-card p-4"
                  data-testid="discover-birth-prompt"
                >
                  <div>
                    <h2 id="discover-birth-title" className="font-semibold">
                      {birthYear > 0 ? `Born in ${birthYear}?` : "Born in a great year for games?"}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {birthYear > 0
                        ? "The best games from your birth year."
                        : "Add your birth year to see the best games from that year."}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    className="min-h-11 w-fit sm:min-h-9"
                    onClick={() =>
                      birthYear > 0 ? scrollToSection("discover-birth-row") : setShowSettings(true)
                    }
                  >
                    {birthYear > 0 ? `See ${birthYear}` : "Add birth year"}
                  </Button>
                </section>
              </div>
            </div>

            {/* Recommended for you: only shown once the library says something about the taste */}
            <div id="discover-for-you" className="scroll-mt-16">
              <GameCarouselSection
                title="Recommended for You"
                subtitle="Picked by Questarr from your own library, not an IGDB list"
                queryKey={[...RECOMMENDATIONS_QUERY_KEY, ...carouselFilterKey]}
                queryFn={fetchRecommendedGames}
                staleTime={DISCOVERY_STALE_TIME}
                onStatusChange={handleStatusChange}
                onTrackGame={handleTrackGame}
                onToggleHidden={handleToggleHidden}
                isDiscovery={true}
                highlightPlatform={activePlatform || undefined}
                renderCaption={renderRecommendationCaption}
                hideWhenEmpty
              />
            </div>

            {rowsPending ? (
              rowsPlaceholder
            ) : (
              <>
                {/* Top of the year / all time */}
                <div id="discover-top" className="space-y-4 scroll-mt-16">
                  <div className="flex flex-wrap items-center justify-end gap-4">
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      size="sm"
                      value={topMode}
                      onValueChange={(v) => v && setTopMode(v)}
                      aria-label="Top games period"
                    >
                      <ToggleGroupItem value="year" data-testid="top-mode-year">
                        {currentYear}
                      </ToggleGroupItem>
                      <ToggleGroupItem value="all" data-testid="top-mode-all">
                        All time
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                  {topMode === "all" ? (
                    <GameCarouselSection
                      title="Popular Games"
                      queryKey={["/api/igdb/popular", activePlatform, ...carouselFilterKey]}
                      queryFn={fetchPopularGames}
                      staleTime={DISCOVERY_STALE_TIME}
                      onStatusChange={handleStatusChange}
                      onTrackGame={handleTrackGame}
                      onToggleHidden={handleToggleHidden}
                      isDiscovery={true}
                      highlightPlatform={activePlatform || undefined}
                    />
                  ) : (
                    <GameCarouselSection
                      title={`Top of ${currentYear}`}
                      queryKey={[
                        "/api/igdb/top-year",
                        currentYear,
                        activePlatform,
                        ...carouselFilterKey,
                      ]}
                      queryFn={fetchTopOfYear}
                      staleTime={DISCOVERY_STALE_TIME}
                      onStatusChange={handleStatusChange}
                      onTrackGame={handleTrackGame}
                      onToggleHidden={handleToggleHidden}
                      isDiscovery={true}
                      highlightPlatform={activePlatform || undefined}
                    />
                  )}
                </div>

                {/* From the year the player was born (opt-in via Discovery Settings) */}
                {birthYear > 0 && (
                  <div id="discover-birth-row" className="scroll-mt-16">
                    <GameCarouselSection
                      title={`Games from ${birthYear}`}
                      subtitle="The best rated games released the year you were born"
                      queryKey={[
                        "/api/igdb/top-year",
                        birthYear,
                        activePlatform,
                        ...carouselFilterKey,
                      ]}
                      queryFn={fetchBirthYearGames}
                      staleTime={DISCOVERY_STALE_TIME}
                      onStatusChange={handleStatusChange}
                      onTrackGame={handleTrackGame}
                      onToggleHidden={handleToggleHidden}
                      isDiscovery={true}
                      highlightPlatform={activePlatform || undefined}
                    />
                  </div>
                )}

                {/* Recent Releases Section */}
                <div id="discover-recent" className="scroll-mt-16">
                  <GameCarouselSection
                    title="Recent Releases"
                    queryKey={["/api/igdb/recent", activePlatform, ...carouselFilterKey]}
                    queryFn={fetchRecentGames}
                    staleTime={DISCOVERY_STALE_TIME}
                    onStatusChange={handleStatusChange}
                    onTrackGame={handleTrackGame}
                    onToggleHidden={handleToggleHidden}
                    isDiscovery={true}
                    highlightPlatform={activePlatform || undefined}
                  />
                </div>

                {/* Upcoming Releases Section */}
                <div id="discover-soon" className="scroll-mt-16">
                  <GameCarouselSection
                    title="Coming Soon"
                    queryKey={["/api/igdb/upcoming", activePlatform, ...carouselFilterKey]}
                    queryFn={fetchUpcomingGames}
                    staleTime={DISCOVERY_STALE_TIME}
                    onStatusChange={handleStatusChange}
                    onTrackGame={handleTrackGame}
                    onToggleHidden={handleToggleHidden}
                    isDiscovery={true}
                    highlightPlatform={activePlatform || undefined}
                  />
                </div>
              </>
            )}

            <DiscoverQuiz
              genres={displayGenres}
              filterGames={filterGames}
              filterKey={carouselFilterKey}
              staleTime={DISCOVERY_STALE_TIME}
              onStatusChange={handleStatusChange}
              onTrackGame={handleTrackGame}
              onToggleHidden={handleToggleHidden}
            />

            {rowsPending ? (
              rowsPlaceholder
            ) : (
              <>
                {/* By Genre Section */}
                <div id="discover-genre" className="space-y-4 scroll-mt-16">
                  <div className="flex items-center gap-4">
                    <h2 className="text-xl font-semibold">By Genre</h2>
                    <Select value={selectedGenre} onValueChange={setSelectedGenre}>
                      <SelectTriggerWithSpinner
                        className="w-[180px]"
                        data-testid="select-genre"
                        loading={isFetchingGenres}
                      >
                        <SelectValue placeholder="Select genre" />
                      </SelectTriggerWithSpinner>
                      <SelectContent>
                        {displayGenres.map((genre: Genre) => (
                          <SelectItem key={genre.id} value={genre.name}>
                            {genre.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <GameCarouselSection
                    title={`${selectedGenre} Games`}
                    queryKey={[
                      "/api/igdb/genre",
                      debouncedGenre,
                      activePlatform,
                      ...carouselFilterKey,
                    ]}
                    queryFn={fetchGamesByGenre}
                    staleTime={DISCOVERY_STALE_TIME}
                    onStatusChange={handleStatusChange}
                    onTrackGame={handleTrackGame}
                    onToggleHidden={handleToggleHidden}
                    isDiscovery={true}
                    highlightPlatform={activePlatform || undefined}
                  />
                </div>
              </>
            )}

            {/* By Platform Section -- hidden entirely (not just skipped-reset)
                when the Platforms setting selects platforms with zero overlap
                against the IGDB list: otherwise the carousel would keep
                showing a stale selectedPlatform's cached results, since the
                selection-sync effect above has nothing to snap it to. */}
            {displayPlatforms.length > 0 && (
              <div id="discover-platform" className="space-y-4 scroll-mt-16">
                <div className="flex items-center gap-4">
                  <h2 className="text-xl font-semibold">By Platform</h2>
                  <Select value={selectedPlatform} onValueChange={setSelectedPlatform}>
                    <SelectTriggerWithSpinner
                      className="w-[180px]"
                      data-testid="select-platform"
                      loading={isFetchingPlatforms}
                    >
                      <SelectValue placeholder="Select platform" />
                    </SelectTriggerWithSpinner>
                    <SelectContent>
                      {displayPlatforms.map((platform: Platform) => (
                        <SelectItem key={platform.id} value={platform.name}>
                          {platform.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <GameCarouselSection
                  title={`${selectedPlatform} Games`}
                  queryKey={["/api/igdb/platform", debouncedPlatform, ...carouselFilterKey]}
                  queryFn={fetchGamesByPlatform}
                  staleTime={DISCOVERY_STALE_TIME}
                  onStatusChange={handleStatusChange}
                  onTrackGame={handleTrackGame}
                  onToggleHidden={handleToggleHidden}
                  isDiscovery={true}
                  highlightPlatform={debouncedPlatform}
                />
              </div>
            )}
          </TabsContent>

          <TabsContent value="rss" className="space-y-6">
            <div className="flex justify-between items-center bg-muted/30 p-4 rounded-lg">
              <div>
                <h3 className="font-semibold">RSS Feed Discovery</h3>
                <p className="text-sm text-muted-foreground">
                  Track releases from your favorite sites.
                </p>
              </div>
              <RssSettings />
            </div>
            <RssFeedList />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

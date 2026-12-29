import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
} from "@/components/ui/drawer";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import ReleaseScoreBadge, { XrelStatusBadge } from "@/components/ReleaseScoreBadge";
import ReleaseTrustBadge from "@/components/ReleaseTrustBadge";
import ReleaseStatusBadges from "@/components/ReleaseStatusBadges";
import {
  findGrabbedRelease,
  grabbedState,
  versionMarker,
  type TrackedRelease,
} from "@/lib/release-markers";
import type { ReleaseEvaluation } from "@shared/release-scoring";
import type { ReleaseTrust } from "@shared/release-trust";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu";
import { MultiSelect } from "@/components/ui/multi-select";
import { Label } from "@/components/ui/label";
import {
  Download,
  Loader2,
  PackagePlus,
  SlidersHorizontal,
  Newspaper,
  Magnet,
  MoreVertical,
  Copy,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Activity,
  Ban,
  Info,
} from "lucide-react";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { cn, copyToClipboard, safeUrl, isDiscoveryId, mapGameToInsertGame } from "@/lib/utils";
import { getSocket } from "@/lib/socket";
import {
  type Game,
  type Indexer,
  type UserSettings,
  type Downloader,
  downloadRulesSchema,
} from "@shared/schema";
import {
  getCategoryLabel,
  groupDownloadsByCategory,
  type DownloadCategory,
} from "@shared/download-categorizer";
import { inferReleaseCategory } from "@shared/version-utils";
import { DEFAULT_BUNDLE_EXTRA_MAX_PERCENT, suggestBundleExtras } from "@shared/bundle-suggestions";
import type { ReleaseType } from "@shared/typesafe-types";
import {
  parseReleaseMetadata,
  matchesPlatformFilter,
  normalizeTitle,
  type CanonicalPlatform,
} from "@shared/title-utils";
import { canonicalPlatformsForIgdbIds, matchesSelectedIgdbPlatform } from "@shared/platforms";
import { isTorrentDownloaderType, isUsenetCapableDownloaderType } from "@shared/downloader-types";

type SortField = "score" | "seeders" | "date" | "size" | "priority";

/** Health used for tie-breaks: grabs for usenet, seeders for torrents (unknown ranks below 0). */
const healthOf = (item: DownloadItem): number =>
  isUsenetItem(item) ? (item.grabs ?? 0) : (item.seeders ?? -1);

interface DownloadItem {
  title: string;
  link: string;
  pubDate: string;
  description?: string;
  category?: string;
  size?: number;
  seeders?: number;
  leechers?: number;
  downloadVolumeFactor?: number;
  uploadVolumeFactor?: number;
  guid?: string;
  comments?: string;
  indexerId?: string;
  indexerName?: string;
  downloadType?: "torrent" | "usenet";
  // Usenet-specific fields
  grabs?: number;
  age?: number;
  files?: number;
  poster?: string;
  group?: string;
  aiReleaseType?: ReleaseType;
  aiReleaseTypeConfidence?: number;
  evaluation?: ReleaseEvaluation;
  trust?: ReleaseTrust;
  blacklisted?: boolean;
}

interface SearchResult {
  items: DownloadItem[];
  total: number;
  offset: number;
  blacklistedCount?: number;
  /** The simpler query variant that produced the results, when the full title found nothing. */
  queryUsed?: string;
  errors?: string[];
}

interface GameDownloadDialogProps {
  game: Game | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type ReleaseMetadata = ReturnType<typeof parseReleaseMetadata>;

function formatDate(dateString: string): string {
  try {
    return new Date(dateString).toLocaleDateString();
  } catch {
    return dateString;
  }
}

import { apiRequest, ApiError } from "@/lib/queryClient";
import { useDebounce } from "@/hooks/use-debounce";
import {
  formatBytes,
  formatAge,
  isUsenetItem,
  hasCompatibleDownloader,
  countUnsupportedReleases,
} from "@/lib/downloads-utils";
import {
  SearchFallbackNotice,
  UnsupportedReleasesNotice,
  UNSUPPORTED_RELEASE_TITLE,
} from "@/components/SearchResultNotices";
import { useIsMobile } from "@/hooks/use-mobile";

const SEARCH_DEBOUNCE_MS = 1000;
const NO_TRACKED_RELEASES: TrackedRelease[] = [];

type ReleaseMetadataBadgesProps = Readonly<{
  metadata: ReleaseMetadata;
  isUsenet: boolean;
  downloadVolumeFactor?: number | undefined;
  className?: string;
}>;

function ReleaseMetadataBadges({
  metadata,
  isUsenet,
  downloadVolumeFactor,
  className,
}: ReleaseMetadataBadgesProps) {
  const hasMetadata =
    metadata.version ||
    (metadata.languages && metadata.languages.length > 0) ||
    metadata.drm ||
    metadata.platform ||
    metadata.isScene ||
    (!isUsenet && downloadVolumeFactor === 0);

  if (!hasMetadata) {
    return null;
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      {metadata.version && (
        <Badge
          variant="secondary"
          className="h-5 px-1.5 text-xs font-mono bg-blue-500/10 text-blue-600 dark:text-blue-400 border-none"
        >
          {metadata.version}
        </Badge>
      )}
      {metadata.languages?.map((lang) => (
        <Badge
          key={lang}
          variant="secondary"
          className="h-5 px-1.5 text-xs bg-green-500/10 text-green-600 dark:text-green-400 border-none"
        >
          {lang}
        </Badge>
      ))}
      {metadata.drm && (
        <Badge
          variant="secondary"
          className="h-5 px-1.5 text-xs bg-purple-500/10 text-purple-600 dark:text-purple-400 border-none"
        >
          {metadata.drm}
        </Badge>
      )}
      {metadata.platform && (
        <Badge
          variant="secondary"
          className="h-5 px-1.5 text-xs bg-orange-500/10 text-orange-600 dark:text-orange-400 border-none"
        >
          {metadata.platform}
        </Badge>
      )}
      {metadata.isScene && (
        <Badge
          variant="outline"
          className="h-5 px-1.5 text-xs border-muted-foreground/30 text-muted-foreground uppercase tracking-tighter"
        >
          Scene
        </Badge>
      )}
      {!isUsenet && downloadVolumeFactor === 0 && (
        <Badge
          variant="secondary"
          className="h-5 px-1.5 text-[10px] bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 border-none uppercase tracking-tighter"
        >
          Freeleech
        </Badge>
      )}
    </div>
  );
}

/** Renders release search, filtering, and download controls for a game. */
export default function GameDownloadDialog({ game, open, onOpenChange }: GameDownloadDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Discover and search results carry a temporary "igdb-<id>" id, which the
  // download and blacklist endpoints reject. Add such a game to the library
  // on first use and send its real id instead.
  // Every cached value is keyed by the dialog game's id, so a result for one
  // game can never be used for the next one.
  type ResolvedId = { forId: string; id: string };
  const [resolvedGame, setResolvedGame] = useState<ResolvedId | null>(null);
  const libraryGameId = resolvedGame && resolvedGame.forId === game?.id ? resolvedGame.id : null;
  // Mirrors resolvedGame for mutation callbacks, which run before the re-render.
  const resolvedGameRef = useRef<ResolvedId | null>(null);
  const currentGameId = useCallback(() => {
    const resolved = resolvedGameRef.current;
    return resolved && resolved.forId === game?.id ? resolved.id : game?.id;
  }, [game?.id]);

  // Shared by actions fired before the first add returns, so they don't each
  // POST the game and create duplicate library rows.
  const pendingAddRef = useRef<{ forId: string; promise: Promise<string> } | null>(null);

  const ensureLibraryGameId = useCallback(async (): Promise<string | undefined> => {
    if (!game) return undefined;
    if (!isDiscoveryId(game.id)) return game.id;
    const forId = game.id;
    if (resolvedGameRef.current?.forId === forId) return resolvedGameRef.current.id;
    if (pendingAddRef.current?.forId === forId) return pendingAddRef.current.promise;

    const promise = (async () => {
      let added: Game;
      try {
        const response = await apiRequest("POST", "/api/games", {
          ...mapGameToInsertGame(game),
          status: "wanted",
        });
        added = (await response.json()) as Game;
      } catch (error) {
        const existing =
          error instanceof ApiError && error.status === 409
            ? (error.data as { game?: Game } | undefined)?.game
            : undefined;
        if (!existing) throw error;
        added = existing;
      }
      const resolved = { forId, id: added.id };
      resolvedGameRef.current = resolved;
      setResolvedGame(resolved);
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      return added.id;
    })().finally(() => {
      if (pendingAddRef.current?.forId === forId) pendingAddRef.current = null;
    });
    pendingAddRef.current = { forId, promise };
    return promise;
  }, [game, queryClient]);
  const isMobile = useIsMobile();
  const [searchQuery, setSearchQuery] = useState("");
  // Every search fans out to all enabled indexers, so wait for the user to pause typing
  // long enough that partial queries don't flood the indexers (and trigger their backoff).
  const debouncedTypedQuery = useDebounce(searchQuery, SEARCH_DEBOUNCE_MS);
  // The prefill on open is a single query, not typing: it must not wait for the debounce.
  const debouncedSearchQuery =
    game && searchQuery === game.title ? searchQuery : debouncedTypedQuery;
  const [downloadingGuid, setDownloadingGuid] = useState<string | null>(null);
  const [showBundleDialog, setShowBundleDialog] = useState(false);
  const [selectedMainDownload, setSelectedMainDownload] = useState<DownloadItem | null>(null);
  const [isDirectDownloadMode, setIsDirectDownloadMode] = useState(false);
  // Updates ticked in the bundle dialog, by release key (not list position), so fresh results
  // replacing the list can never make a tick point at a different update.
  const [selectedUpdateKeys, setSelectedUpdateKeys] = useState<Set<string>>(new Set());
  // Optional extras offered with the main release, by release key; never ticked by default.
  const [selectedExtraKeys, setSelectedExtraKeys] = useState<Set<string>>(new Set());
  const [bundleExtraMaxPercent, setBundleExtraMaxPercent] = useState<number>(
    DEFAULT_BUNDLE_EXTRA_MAX_PERCENT
  );

  // Filter states
  const [minSeeders, setMinSeeders] = useState<number>(0);
  const meetsSeederThreshold = useCallback(
    (t: DownloadItem) => isUsenetItem(t) || t.seeders === undefined || t.seeders >= minSeeders,
    [minSeeders]
  );
  const [hideRejected, setHideRejected] = useState(true);
  const [selectedIndexer, setSelectedIndexer] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortField>("score");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [showFilters, setShowFilters] = useState(false);
  const [visibleCategories, setVisibleCategories] = useState<Set<DownloadCategory>>(
    new Set(["main", "update", "dlc", "extra", "packs"] as DownloadCategory[])
  );
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  // Tracks whether dialog defaults have already been applied for the current open session.
  // This prevents settings refetches from overwriting user-made changes after initialization.
  const defaultsAppliedRef = useRef(false);
  // Tracks whether platform preselection has been applied this dialog session to prevent
  // re-applying it (and overriding the user's manual choice) if userSettings refetches.
  const platformPreselectedRef = useRef(false);
  // Tracks whether the /api/games invalidation has already fired for this dialog session
  // to avoid re-invalidating (and re-rendering the full library) on every new search result.
  const hasInvalidatedRef = useRef(false);

  const setDefaults = useCallback(() => {
    setSearchQuery("");
    setShowBundleDialog(false);
    setSelectedMainDownload(null);
    setIsDirectDownloadMode(false);
    setSelectedUpdateKeys(new Set());
    setSelectedExtraKeys(new Set());
    setBundleExtraMaxPercent(DEFAULT_BUNDLE_EXTRA_MAX_PERCENT);
    setMinSeeders(0);
    setHideRejected(true);
    setSelectedIndexer("all");
    setSortBy("score");
    setSortOrder("desc");
    setShowFilters(false);
    setVisibleCategories(
      new Set(["main", "update", "dlc", "extra", "packs"] as DownloadCategory[])
    );
    setSelectedGroups([]);
    setSelectedPlatforms([]);
    defaultsAppliedRef.current = false;
    platformPreselectedRef.current = false;
    hasInvalidatedRef.current = false;
  }, []);

  const { data: userSettings } = useQuery<UserSettings>({
    queryKey: ["/api/settings"],
    enabled: open,
  });

  const applyDownloadRules = useCallback(() => {
    if (userSettings?.downloadRules) {
      try {
        const rules = downloadRulesSchema.parse(JSON.parse(userSettings.downloadRules));
        setMinSeeders(rules.minSeeders);
        setHideRejected(rules.hideRejected);
        setBundleExtraMaxPercent(rules.bundleExtraMaxPercent);
        setSortBy(rules.sortBy);
        setSortOrder("desc");
        if (rules.visibleCategories) {
          setVisibleCategories(new Set(rules.visibleCategories as DownloadCategory[]));
        }
      } catch (error) {
        console.warn("Failed to apply download rules from settings", error);
      }
    }
    if (userSettings?.preferredPlatform && !platformPreselectedRef.current) {
      // The preferred platform must also be allowed by the Platforms setting;
      // otherwise preselecting it would hide every release and show a warning
      // that blames the wrong filter.
      const allowed = canonicalPlatformsForIgdbIds(userSettings?.importPlatformIds);
      const preferredAllowed =
        allowed.length === 0 ||
        allowed.includes(userSettings.preferredPlatform as CanonicalPlatform);
      if (preferredAllowed) {
        setSelectedPlatforms([userSettings.preferredPlatform]);
      }
      platformPreselectedRef.current = true;
    }
  }, [
    userSettings?.downloadRules,
    userSettings?.preferredPlatform,
    userSettings?.importPlatformIds,
  ]);

  // Initialize search query only when the dialog opens or game changes — not on settings refetch.
  useEffect(() => {
    if (open && game) {
      setSearchQuery(game.title);
    } else if (!open) {
      setDefaults();
    }
  }, [open, game, setDefaults]);

  // Apply settings-derived defaults only once per dialog session so later refetches
  // do not overwrite manual adjustments the user makes in the UI.
  useEffect(() => {
    if (open && game && userSettings && !defaultsAppliedRef.current) {
      applyDownloadRules();
      defaultsAppliedRef.current = true;
    }
  }, [open, game, userSettings, applyDownloadRules]);

  const buildSearchQueryKey = (gameId: string | undefined) =>
    gameId
      ? `/api/search?query=${encodeURIComponent(debouncedSearchQuery)}&gameId=${gameId}`
      : `/api/search?query=${encodeURIComponent(debouncedSearchQuery)}`;
  // Once a Discover game is in the library, search with its real id so the
  // server applies that game's release blacklist.
  const searchQueryKey = buildSearchQueryKey(libraryGameId ?? game?.id);

  const { data: searchResults, isLoading: isSearchLoading } = useQuery<SearchResult>({
    queryKey: [searchQueryKey],
    enabled: open && debouncedSearchQuery.trim().length > 0,
  });
  // While the user is still typing (input differs from the debounced query), the previous
  // results are stale: show the searching state so they can't be picked by mistake.
  const isSearching = isSearchLoading || searchQuery !== debouncedSearchQuery;

  // When a canonical search returns results, refresh the games list so the "Has results" badge
  // reflects the updated searchResultsAvailable flag. Only invalidate once per dialog session.
  useEffect(() => {
    if (!searchResults || !game) return;
    if (searchResults.items.length === 0) return;
    if (hasInvalidatedRef.current) return;
    if (normalizeTitle(debouncedSearchQuery) !== normalizeTitle(game.title)) return;
    hasInvalidatedRef.current = true;
    queryClient.invalidateQueries({ queryKey: ["/api/games"] });
  }, [searchResults, game, debouncedSearchQuery, queryClient]);

  const { data: enabledIndexers } = useQuery<Indexer[]>({
    queryKey: ["/api/indexers/enabled"],
    enabled: open,
  });

  const { data: downloaders = [], isSuccess: downloadersLoaded } = useQuery<Downloader[]>({
    queryKey: ["/api/downloaders/enabled"],
    enabled: open,
  });

  // Releases already grabbed for this game, to mark them in the results. Same query as the
  // game details page, and refreshed by the download mutations below. A Discover game that is
  // not in the library yet has none.
  const trackedGameId = libraryGameId ?? (game && !isDiscoveryId(game.id) ? game.id : null);
  const { data: trackedData } = useQuery<TrackedRelease[]>({
    queryKey: [`/api/games/${trackedGameId}/downloads`],
    enabled: open && trackedGameId !== null,
    // Reload on every open: a download may have finished while the dialog was closed and its
    // listener below was gone.
    staleTime: 0,
  });
  // The dialog also opens from game cards, without the details page's listener: follow the
  // download status pushed by the server here too, so a marker doesn't stay on "Downloading".
  useEffect(() => {
    if (!open || trackedGameId === null) return;
    const socket = getSocket();
    const handler = (gameId: string) => {
      if (gameId === trackedGameId) {
        queryClient.invalidateQueries({ queryKey: [`/api/games/${trackedGameId}/downloads`] });
      }
    };
    socket.on("downloadUpdate", handler);
    return () => {
      socket.off("downloadUpdate", handler);
    };
  }, [open, trackedGameId, queryClient]);
  // The markers are an extra: an unexpected response must not break the results.
  const trackedReleases = Array.isArray(trackedData) ? trackedData : NO_TRACKED_RELEASES;
  const installedVersion = game?.installedVersion;

  // A release no configured downloader can take (a Usenet result with only torrent clients, or
  // the opposite) is flagged and its download disabled, instead of failing at download time.
  const isUnsupportedRelease = (download: DownloadItem) =>
    downloadersLoaded && downloaders.length > 0 && !hasCompatibleDownloader(download, downloaders);
  const downloadButtonState = (download: DownloadItem) => ({
    disabled:
      downloadingGuid === (download.guid || download.link) || isUnsupportedRelease(download),
    title: isUnsupportedRelease(download) ? UNSUPPORTED_RELEASE_TITLE : undefined,
  });
  const unsupportedCounts = useMemo(
    () =>
      downloadersLoaded && downloaders.length > 0
        ? countUnsupportedReleases(searchResults?.items ?? [], downloaders)
        : { torrent: 0, usenet: 0 },
    [downloadersLoaded, searchResults?.items, downloaders]
  );

  // Maps indexer name -> configured priority (lower number = higher priority) so
  // results can be sorted to match the order set on Management > Indexers.
  const indexerPriorityMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const indexer of enabledIndexers ?? []) {
      map.set(indexer.name, indexer.priority);
    }
    return map;
  }, [enabledIndexers]);

  // Categorize downloads
  const categorizedDownloads = useMemo(() => {
    if (!searchResults?.items) return { main: [], update: [], dlc: [], extra: [], packs: [] };
    return groupDownloadsByCategory(searchResults.items);
  }, [searchResults?.items]);

  // Distinct indexer names actually present in the current results, regardless of
  // whether they're still in the user's enabled-indexers list. Used to decide when
  // the Priority column is meaningful (i.e. results span more than one indexer).
  const resultIndexerNames = useMemo(() => {
    if (!searchResults?.items) return [];
    const indexers = new Set(
      searchResults.items
        .map((item) => item.indexerName)
        .filter((name): name is string => Boolean(name))
    );
    return Array.from(indexers);
  }, [searchResults?.items]);

  const availableIndexers = useMemo(() => {
    if (enabledIndexers) {
      const enabledNames = new Set(enabledIndexers.map((i) => i.name));
      return resultIndexerNames
        .filter((name) => enabledNames.has(name))
        .sort((a, b) => a.localeCompare(b));
    }
    return [...resultIndexerNames].sort((a, b) => a.localeCompare(b));
  }, [resultIndexerNames, enabledIndexers]);

  const availableGroups = useMemo(() => {
    if (!searchResults?.items) return [];
    const groups = new Set(
      searchResults.items
        .map((item) => item.group)
        .filter((group): group is string => Boolean(group))
    );
    return Array.from(groups).sort((a, b) => a.localeCompare(b));
  }, [searchResults?.items]);

  // Pre-calculate release metadata once per item to avoid repeated regex operations
  const itemsMetadata = useMemo(() => {
    if (!searchResults?.items) return new Map<string, ReturnType<typeof parseReleaseMetadata>>();
    return new Map(
      searchResults.items.map((item) => [item.title, parseReleaseMetadata(item.title)])
    );
  }, [searchResults?.items]);

  const availablePlatforms = useMemo(() => {
    const metas = Array.from(itemsMetadata.values());
    const platforms = new Set(
      metas.map((meta) => meta.platform).filter((p): p is string => Boolean(p))
    );
    // PC also covers releases with no detected platform — add it when such items exist
    if (metas.some((meta) => !meta.platform)) {
      platforms.add("PC");
    }
    // The Platforms setting narrows this dropdown the same way it narrows the
    // Library and Discover selectors.
    const allowed = new Set<string>(canonicalPlatformsForIgdbIds(userSettings?.importPlatformIds));
    return Array.from(platforms)
      .filter((p) => allowed.size === 0 || allowed.has(p))
      .sort((a, b) => a.localeCompare(b))
      .map((p) => ({ label: p, value: p }));
  }, [itemsMetadata, userSettings?.importPlatformIds]);

  const itemPubDateTimestamps = useMemo(() => {
    if (!searchResults?.items) return new Map<string, number>();
    return new Map(
      searchResults.items.map((item) => [item.guid || item.link, new Date(item.pubDate).getTime()])
    );
  }, [searchResults?.items]);

  // Apply filters and sorting
  const filteredCategorizedDownloads = useMemo(() => {
    const filtered: Record<DownloadCategory, DownloadItem[]> = {
      main: [],
      update: [],
      dlc: [],
      extra: [],
      packs: [],
    };

    for (const [category, downloads] of Object.entries(categorizedDownloads) as [
      DownloadCategory,
      DownloadItem[],
    ][]) {
      if (!visibleCategories.has(category)) continue;

      filtered[category] = downloads
        .filter((t) => meetsSeederThreshold(t))
        .filter((t) => !hideRejected || t.evaluation?.accepted !== false)
        .filter((t) => selectedIndexer === "all" || t.indexerName === selectedIndexer)
        .filter((t) => selectedGroups.length === 0 || (t.group && selectedGroups.includes(t.group)))
        .filter((t) => {
          const platform = itemsMetadata.get(t.title)?.platform;
          // Platforms setting first: releases outside the user's platforms are
          // never offered, regardless of the in-dialog selection below.
          if (!matchesSelectedIgdbPlatform(platform, userSettings?.importPlatformIds)) return false;
          if (selectedPlatforms.length === 0) return true;
          return selectedPlatforms.some((sp) => matchesPlatformFilter(platform, sp));
        })
        .sort((a, b) => {
          // Rejected releases sort below accepted ones whatever the sort field or direction.
          const aEval = a.evaluation;
          const bEval = b.evaluation;
          if (aEval && bEval && aEval.accepted !== bEval.accepted) {
            return aEval.accepted ? -1 : 1;
          }
          let comparison;
          if (sortBy === "score") {
            comparison = (bEval?.score ?? 0) - (aEval?.score ?? 0);
            if (comparison === 0) {
              // Ties follow the server order (protocol, indexer priority, health) whichever
              // way the score column is sorted, so they are negated ahead of the final flip.
              let tie = 0;
              if (aEval && bEval && aEval.preferredProtocol !== bEval.preferredProtocol) {
                tie = aEval.preferredProtocol ? -1 : 1;
              }
              if (tie === 0) {
                const aPriority = indexerPriorityMap.get(a.indexerName ?? "");
                const bPriority = indexerPriorityMap.get(b.indexerName ?? "");
                if (aPriority !== undefined && bPriority !== undefined) {
                  tie = aPriority - bPriority;
                } else if (aPriority !== bPriority) {
                  tie = aPriority === undefined ? 1 : -1;
                }
              }
              if (tie === 0) {
                tie = healthOf(b) - healthOf(a);
              }
              comparison = sortOrder === "desc" ? tie : -tie;
            }
          } else if (sortBy === "seeders") {
            // Unknown seeder counts sort after real values in both directions
            const aKnown = isUsenetItem(a) || a.seeders !== undefined;
            const bKnown = isUsenetItem(b) || b.seeders !== undefined;
            if (!aKnown || !bKnown) {
              if (!aKnown && !bKnown) return 0;
              return aKnown ? -1 : 1;
            }
            comparison = healthOf(b) - healthOf(a);
          } else if (sortBy === "date") {
            const keyA = a.guid || a.link;
            const keyB = b.guid || b.link;
            comparison =
              (itemPubDateTimestamps.get(keyB) ?? 0) - (itemPubDateTimestamps.get(keyA) ?? 0);
          } else if (sortBy === "priority") {
            // Lower priority number = higher-priority indexer, so it sorts first by default.
            // Indexers with no configured priority (e.g. since removed/disabled) always sort
            // last, regardless of the chosen sort direction.
            const aPriority = indexerPriorityMap.get(a.indexerName ?? "");
            const bPriority = indexerPriorityMap.get(b.indexerName ?? "");
            if (aPriority === undefined || bPriority === undefined) {
              if (aPriority === undefined && bPriority === undefined) return 0;
              return aPriority === undefined ? 1 : -1;
            }
            comparison = aPriority - bPriority;
          } else {
            comparison = (b.size ?? 0) - (a.size ?? 0);
          }
          return sortOrder === "desc" ? comparison : -comparison;
        });
    }

    return filtered;
  }, [
    categorizedDownloads,
    itemsMetadata,
    meetsSeederThreshold,
    hideRejected,
    selectedIndexer,
    sortBy,
    sortOrder,
    visibleCategories,
    selectedGroups,
    selectedPlatforms,
    itemPubDateTimestamps,
    indexerPriorityMap,
    userSettings?.importPlatformIds,
  ]);

  // Rejected releases the checkbox hides: only those that every other filter would show, so the
  // badge matches what unticking "Hide rejected releases" brings back.
  const rejectedCount = useMemo(() => {
    let count = 0;
    for (const [category, downloads] of Object.entries(categorizedDownloads) as [
      DownloadCategory,
      DownloadItem[],
    ][]) {
      if (!visibleCategories.has(category)) continue;
      count += downloads.filter((t) => {
        if (t.evaluation?.accepted !== false) return false;
        if (!meetsSeederThreshold(t)) return false;
        if (selectedIndexer !== "all" && t.indexerName !== selectedIndexer) return false;
        if (selectedGroups.length > 0 && !(t.group && selectedGroups.includes(t.group))) {
          return false;
        }
        const platform = itemsMetadata.get(t.title)?.platform;
        if (!matchesSelectedIgdbPlatform(platform, userSettings?.importPlatformIds)) return false;
        return (
          selectedPlatforms.length === 0 ||
          selectedPlatforms.some((sp) => matchesPlatformFilter(platform, sp))
        );
      }).length;
    }
    return count;
  }, [
    categorizedDownloads,
    itemsMetadata,
    meetsSeederThreshold,
    selectedIndexer,
    selectedGroups,
    selectedPlatforms,
    visibleCategories,
    userSettings?.importPlatformIds,
  ]);

  const downloadMutation = useMutation({
    mutationFn: async (downloads: DownloadItem[]) => {
      const gameId = await ensureLibraryGameId();
      const results = [];
      for (const download of downloads) {
        const response = await apiRequest("POST", "/api/downloads", {
          url: download.link,
          title: download.title,
          gameId,
          downloadType: isUsenetItem(download) ? "usenet" : "torrent",
          releaseCategory: inferReleaseCategory(
            download.title,
            download.aiReleaseType,
            download.aiReleaseTypeConfidence
          ),
        });
        results.push(await response.json());
      }
      return results;
    },
    onSuccess: (results, variables) => {
      const successfulResults = results.filter((r) => r.success);
      const successCount = successfulResults.length;
      const failedResults = results
        .map((r, i) => ({ result: r, download: variables[i]! }))
        .filter(({ result }) => !result.success);
      if (successCount === 0) {
        toast({ title: "Failed to start download", variant: "destructive" });
        return;
      }
      const downloaderNames = Array.from(
        new Set(successfulResults.map((r) => r.downloaderName).filter(Boolean))
      );
      const titleSuffix = downloaderNames.length === 1 ? ` to ${downloaderNames[0]}` : "";
      toast({
        title: `${successCount} download(s) sent${titleSuffix}`,
        description:
          results.length > 1 ? `Added ${successCount} of ${results.length} downloads` : undefined,
      });
      if (failedResults.length > 0) {
        toast({
          title: `${failedResults.length} download(s) failed`,
          description: failedResults.map(({ download }) => download.title).join(", "),
          variant: "destructive",
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/downloads"] });
      queryClient.invalidateQueries({ queryKey: ["/api/downloads/summary"] });
      const gameId = currentGameId();
      if (gameId) {
        queryClient.invalidateQueries({ queryKey: [`/api/games/${gameId}/downloads`] });
      }
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to start download",
        description: error.message,
        variant: "destructive",
      });
    },
    onSettled: () => {
      setDownloadingGuid(null);
      setShowBundleDialog(false);
      setSelectedMainDownload(null);
    },
  });

  const sendToDownloaderMutation = useMutation({
    mutationFn: async ({
      download,
      downloaderId,
    }: {
      download: DownloadItem;
      downloaderId: string;
      downloaderName: string;
    }) => {
      const gameId = await ensureLibraryGameId();
      const response = await apiRequest("POST", `/api/downloaders/${downloaderId}/downloads`, {
        url: download.link,
        title: download.title,
        gameId,
        downloadType: isUsenetItem(download) ? "usenet" : "torrent",
        releaseCategory: inferReleaseCategory(
          download.title,
          download.aiReleaseType,
          download.aiReleaseTypeConfidence
        ),
      });
      return response.json();
    },
    onSuccess: (result, variables) => {
      if (result.success) {
        if (result.tracked === false) {
          toast({
            title: `Download sent to ${variables.downloaderName}`,
            description:
              "Questarr could not link it to this game, so its progress will not show up here.",
            variant: "destructive",
          });
        } else {
          toast({ title: `Download sent to ${variables.downloaderName}` });
        }
        queryClient.invalidateQueries({ queryKey: ["/api/downloads"] });
        queryClient.invalidateQueries({ queryKey: ["/api/downloads/summary"] });
        const gameId = currentGameId();
        if (gameId) {
          queryClient.invalidateQueries({ queryKey: [`/api/games/${gameId}/downloads`] });
        }
      } else {
        toast({ title: result.message || "Failed to start download", variant: "destructive" });
      }
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to start download",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const blacklistMutation = useMutation({
    mutationFn: async (item: DownloadItem) => {
      const gameId = await ensureLibraryGameId();
      if (!gameId) throw new Error("No game context");
      await apiRequest("POST", `/api/games/${gameId}/blacklist`, {
        releaseTitle: item.title,
        indexerName: item.indexerName ?? null,
      });
    },
    onSuccess: (_data, item) => {
      const remaining = queryClient.getQueryData<SearchResult>([searchQueryKey]);
      const filtered = remaining && {
        ...remaining,
        items: remaining.items.filter((i) => i.title !== item.title),
      };
      // A Discover game just added to the library searches under its real id
      // from the next render on: seed that key too so the dialog doesn't flash.
      const resolvedKey = buildSearchQueryKey(currentGameId());
      for (const key of new Set([searchQueryKey, resolvedKey])) {
        queryClient.setQueryData<SearchResult>([key], filtered);
      }
      queryClient.invalidateQueries({ queryKey: ["/api/blacklist"] });
      queryClient.invalidateQueries({ queryKey: [resolvedKey] });
      toast({ description: "Release blacklisted" });
    },
    onError: () => {
      toast({ variant: "destructive", description: "Failed to blacklist release" });
    },
  });

  // guid alone is not unique across indexers
  const releaseKey = (item: DownloadItem) => `${item.guid ?? ""}|${item.link}`;

  // blacklisted updates stay listed (marked risky) but are never ticked by default; updates no
  // configured downloader can take cannot be ticked at all
  const selectableUpdateKeys = () =>
    new Set(
      filteredCategorizedDownloads.update.flatMap((update) =>
        update.blacklisted || isUnsupportedRelease(update) ? [] : [releaseKey(update)]
      )
    );

  // DLC and extras small enough next to the chosen main release to be offered with it
  const suggestedExtrasFor = (main: DownloadItem | null): DownloadItem[] =>
    main
      ? suggestBundleExtras(
          main.size,
          [...filteredCategorizedDownloads.dlc, ...filteredCategorizedDownloads.extra].filter(
            (extra) => !extra.blacklisted && !isUnsupportedRelease(extra)
          ),
          bundleExtraMaxPercent
        )
      : [];
  const suggestedExtras = suggestedExtrasFor(selectedMainDownload);
  const selectedBundleItems = (): DownloadItem[] => {
    // resolved against the current results: a ticked update that is no longer listed is dropped
    const updates = filteredCategorizedDownloads.update.filter(
      (d) => selectedUpdateKeys.has(releaseKey(d)) && !isUnsupportedRelease(d)
    );
    const extras = suggestedExtras.filter((extra) => selectedExtraKeys.has(releaseKey(extra)));
    return [...updates, ...extras];
  };
  // an extra that stops being offered (filters or downloaders changed) is also dropped from the
  // selection, so it cannot come back ticked if it is offered again
  const offeredExtraKeys = suggestedExtras.map(releaseKey).join("\n");
  useEffect(() => {
    const offered = new Set(offeredExtraKeys === "" ? [] : offeredExtraKeys.split("\n"));
    setSelectedExtraKeys((prev) => {
      const kept = new Set(Array.from(prev).filter((key) => offered.has(key)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [offeredExtraKeys]);
  // counted from the items that would really be sent, so a selection whose release is no
  // longer offered never inflates it
  const selectedBundleCount = selectedBundleItems().length;
  const selectedUpdateCount = filteredCategorizedDownloads.update.filter((d) =>
    selectedUpdateKeys.has(releaseKey(d))
  ).length;

  const handleDownload = (download: DownloadItem) => {
    if (filteredCategorizedDownloads.update.length > 0 || suggestedExtrasFor(download).length > 0) {
      const downloadCategory = groupDownloadsByCategory([download]);
      if (downloadCategory.main.length > 0) {
        setSelectedMainDownload(download);
        setIsDirectDownloadMode(false);
        setSelectedUpdateKeys(selectableUpdateKeys());
        setSelectedExtraKeys(new Set());
        setShowBundleDialog(true);
        return;
      }
    }
    setDownloadingGuid(download.guid || download.link);
    downloadMutation.mutate([download]);
  };

  const handleBundleDownload = (includeUpdates: boolean) => {
    if (!selectedMainDownload) return;
    const guid = selectedMainDownload.guid || selectedMainDownload.link;
    setDownloadingGuid(guid);
    if (includeUpdates && selectedBundleCount > 0) {
      downloadMutation.mutate([selectedMainDownload, ...selectedBundleItems()]);
    } else {
      downloadMutation.mutate([selectedMainDownload]);
    }
  };

  const downloadFile = (download: DownloadItem) => {
    const link = document.createElement("a");
    link.href = download.link;
    const isUsenet = isUsenetItem(download);
    link.download = `${download.title}.${isUsenet ? "nzb" : "torrent"}`;
    link.target = "_blank";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleBundleDirectDownload = async (includeUpdates: boolean) => {
    if (!selectedMainDownload) return;
    if (includeUpdates && selectedBundleCount > 0) {
      const downloads = [selectedMainDownload, ...selectedBundleItems()];
      try {
        const response = await apiRequest("POST", "/api/downloads/bundle", { downloads });
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${selectedMainDownload.title}-bundle.zip`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.URL.revokeObjectURL(url);
        toast({
          title: `Bundle downloaded`,
          description: `ZIP file with ${downloads.length} item(s)`,
        });
      } catch (error) {
        toast({
          title: "Failed to create bundle",
          description: error instanceof Error ? error.message : "Unknown error",
          variant: "destructive",
        });
      }
    } else {
      downloadFile(selectedMainDownload);
      toast({ title: "Download started", description: "File download initiated" });
    }
    setShowBundleDialog(false);
    setSelectedMainDownload(null);
  };

  const toggleUpdateSelection = (update: DownloadItem) => {
    if (isUnsupportedRelease(update)) return;
    const key = releaseKey(update);
    setSelectedUpdateKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleExtraSelection = (key: string) => {
    setSelectedExtraKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAllUpdates = () => setSelectedUpdateKeys(selectableUpdateKeys());
  const deselectAllUpdates = () => setSelectedUpdateKeys(new Set());

  const toggleCategory = (category: DownloadCategory) => {
    setVisibleCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  };

  const toggleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortBy(field);
      setSortOrder("desc");
    }
  };

  const SortHeader = ({
    field,
    label,
    className = "",
  }: {
    field: SortField;
    label: string;
    className?: string;
  }) => (
    <button
      onClick={() => toggleSort(field)}
      className={cn(
        "flex items-center hover:text-foreground transition-colors uppercase tracking-wider font-bold",
        sortBy === field ? "text-foreground" : "text-muted-foreground/70",
        className
      )}
    >
      {label}
      {sortBy === field ? (
        sortOrder === "asc" ? (
          <ArrowUp className="h-3 w-3 ml-1" />
        ) : (
          <ArrowDown className="h-3 w-3 ml-1" />
        )
      ) : (
        <ArrowUpDown className="h-3 w-3 ml-1 opacity-0 group-hover:opacity-100 transition-opacity" />
      )}
    </button>
  );

  if (!game) return null;

  // ─── Shared: Filter panel ─────────────────────────────────────────────────────

  const filterPanel = showFilters && (
    <div
      className={cn(
        "p-4 border rounded-md bg-muted/50",
        isMobile ? "grid grid-cols-1 gap-3" : "grid grid-cols-4 gap-4"
      )}
    >
      <div className="space-y-2">
        <Label htmlFor="indexer" className="text-sm">
          Indexer
        </Label>
        <Select
          value={selectedIndexer}
          onValueChange={setSelectedIndexer}
          disabled={availableIndexers.length === 1}
        >
          <SelectTrigger id="indexer">
            <SelectValue placeholder="All Indexers" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {availableIndexers.length === 1 ? availableIndexers[0] : "All Indexers"}
            </SelectItem>
            {availableIndexers.length > 1 &&
              availableIndexers.map((indexer) => (
                <SelectItem key={indexer} value={indexer as string}>
                  {indexer}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-sm">Release Groups</Label>
        <MultiSelect
          options={availableGroups.map((g) => ({ label: g as string, value: g as string }))}
          selected={selectedGroups}
          onChange={setSelectedGroups}
          placeholder="Select groups..."
          className="w-full"
        />
      </div>

      <div className="space-y-2">
        <Label className="text-sm">Platform</Label>
        <MultiSelect
          options={availablePlatforms}
          selected={selectedPlatforms}
          onChange={setSelectedPlatforms}
          placeholder={availablePlatforms.length === 0 ? "No platforms detected" : "All platforms"}
          className="w-full"
          disabled={availablePlatforms.length === 0}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="minSeeders" className="text-sm">
          Min Seeders
        </Label>
        <Input
          id="minSeeders"
          type="number"
          min="0"
          value={minSeeders}
          onChange={(e) => setMinSeeders(Number.parseInt(e.target.value) || 0)}
          className="w-full"
        />
      </div>

      <div className={cn("flex items-center", !isMobile && "col-span-4")}>
        <Checkbox
          id="hide-rejected"
          checked={hideRejected}
          onCheckedChange={(checked) => setHideRejected(checked === true)}
        />
        <label htmlFor="hide-rejected" className="ml-2 text-sm cursor-pointer">
          Hide rejected releases
        </label>
      </div>

      <div className={cn("space-y-2", !isMobile && "col-span-4")}>
        <Label className="text-sm">Categories</Label>
        <div className="flex flex-wrap gap-2">
          {(["main", "update", "dlc", "packs", "extra"] as const).map((cat) => (
            <div key={cat} className="flex items-center">
              <Checkbox
                id={`cat-${cat}`}
                checked={visibleCategories.has(cat)}
                onCheckedChange={() => toggleCategory(cat)}
              />
              <label htmlFor={`cat-${cat}`} className="ml-2 text-sm cursor-pointer capitalize">
                {getCategoryLabel(cat)}
              </label>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  // ─── Shared: Search + filter bar ─────────────────────────────────────────────

  const searchBar = (
    <div className="space-y-3">
      <Input
        type="text"
        placeholder="Search for downloads..."
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        className="w-full"
      />
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowFilters(!showFilters)}
          className="flex items-center gap-2"
        >
          <SlidersHorizontal className="h-4 w-4" />
          {showFilters ? "Hide Filters" : "Show Filters"}
        </Button>
        {minSeeders > 0 && (
          <Badge variant="secondary" className="text-xs">
            Min Seeders: {minSeeders}
          </Badge>
        )}
        {hideRejected && rejectedCount > 0 && (
          <Badge variant="secondary" className="text-xs">
            {rejectedCount} rejected hidden
          </Badge>
        )}
        <Badge variant="outline" className="text-xs capitalize">
          Sorted by: {sortBy} ({sortOrder === "asc" ? "Asc" : "Desc"})
        </Badge>
      </div>
      {filterPanel}
    </div>
  );

  // ─── Shared: Results body ─────────────────────────────────────────────────────

  const resultsBody = (
    <div className="space-y-4">
      {isSearching && (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Searching...</span>
        </div>
      )}

      {!isSearching && searchResults && searchResults.items.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>No Results Found</CardTitle>
            <CardDescription>
              {searchResults.blacklistedCount
                ? `${searchResults.blacklistedCount} release(s) were found but are all blacklisted. Review your blacklist in the game settings.`
                : "No downloads found for this game. Try configuring indexers in settings."}
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {!isSearching &&
        searchResults &&
        searchResults.items.length > 0 &&
        (() => {
          const totalFiltered = Object.values(filteredCategorizedDownloads).reduce(
            (sum, arr) => sum + arr.length,
            0
          );
          const totalWithoutPlatformFilter = Object.entries(categorizedDownloads).reduce(
            (sum, [cat, downloads]) => {
              if (!visibleCategories.has(cat as DownloadCategory)) return sum;
              return (
                sum +
                downloads
                  .filter((t) => meetsSeederThreshold(t))
                  .filter((t) => !hideRejected || t.evaluation?.accepted !== false)
                  .filter((t) => selectedIndexer === "all" || t.indexerName === selectedIndexer)
                  .filter(
                    (t) =>
                      selectedGroups.length === 0 || (t.group && selectedGroups.includes(t.group))
                  )
                  // Apply the Platforms setting here too, so this baseline reflects
                  // only the in-dialog platform selection. Otherwise a release
                  // hidden by the Platforms setting would make the warning below
                  // claim the preferred-platform filter is at fault, and clearing
                  // that filter would still show nothing.
                  .filter((t) =>
                    matchesSelectedIgdbPlatform(
                      itemsMetadata.get(t.title)?.platform,
                      userSettings?.importPlatformIds
                    )
                  ).length
              );
            },
            0
          );
          const platformFilterHidesAll =
            selectedPlatforms.length > 0 && totalFiltered === 0 && totalWithoutPlatformFilter > 0;

          return (
            <div className="space-y-8">
              <SearchFallbackNotice
                queryUsed={searchResults.queryUsed}
                originalQuery={debouncedSearchQuery}
              />
              <UnsupportedReleasesNotice counts={unsupportedCounts} />

              {platformFilterHidesAll && (
                <div className="flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="flex-1">
                    <span>
                      No results match your preferred platform (
                      <strong>{selectedPlatforms.join(", ")}</strong>).
                    </span>{" "}
                    <button
                      type="button"
                      className="underline hover:text-amber-100 transition-colors"
                      onClick={() => setSelectedPlatforms([])}
                    >
                      Show all results
                    </button>
                  </div>
                </div>
              )}

              {(["main", "update", "dlc", "packs", "extra"] as const).map((category) => {
                const downloadsInCategory = filteredCategorizedDownloads[category] || [];
                if (downloadsInCategory.length === 0) return null;

                return (
                  <div key={category} className="relative">
                    <div className="flex items-center gap-2 mb-3 px-1">
                      <h3 className="font-bold text-lg capitalize tracking-tight">
                        {getCategoryLabel(category)}
                      </h3>
                      <Badge variant="secondary" className="text-xs font-semibold">
                        {downloadsInCategory.length}
                      </Badge>
                    </div>

                    <div className="border rounded-md divide-y mb-4 bg-card">
                      {/* Desktop sticky sort header */}
                      {!isMobile && (
                        <div className="sticky top-0 z-10 bg-muted/95 backdrop-blur-md p-3 text-xs font-bold flex items-center px-4 border-b rounded-t-md group">
                          <div className="flex-1 flex items-center">
                            <span className="text-muted-foreground/70 uppercase tracking-widest">
                              Release Information
                            </span>
                          </div>
                          <div className="flex items-center gap-6 md:gap-10">
                            {resultIndexerNames.length > 1 && (
                              <SortHeader
                                field="priority"
                                label="Priority"
                                className="min-w-[70px] justify-end"
                              />
                            )}
                            <SortHeader
                              field="score"
                              label="Score"
                              className="min-w-[70px] justify-end"
                            />
                            <SortHeader
                              field="date"
                              label="Date"
                              className="min-w-[70px] justify-end"
                            />
                            <SortHeader
                              field="size"
                              label="Size"
                              className="min-w-[70px] justify-end"
                            />
                            <SortHeader
                              field="seeders"
                              label="Health"
                              className="min-w-[70px] justify-end"
                            />
                            <div className="w-[80px] text-right text-muted-foreground/70 uppercase tracking-widest">
                              Actions
                            </div>
                          </div>
                        </div>
                      )}

                      {downloadsInCategory.map((download: DownloadItem) => {
                        const isUsenet = isUsenetItem(download);
                        const metadata =
                          itemsMetadata.get(download.title) ?? parseReleaseMetadata(download.title);

                        let healthColor: string;
                        if (isUsenet) {
                          const grabs = download.grabs ?? 0;
                          if (grabs > 100) healthColor = "text-green-500";
                          else if (grabs > 20) healthColor = "text-amber-500";
                          else healthColor = "text-red-500";
                        } else {
                          const seeders = download.seeders;
                          if (seeders === undefined) healthColor = "text-muted-foreground";
                          else if (seeders >= 20) healthColor = "text-green-500";
                          else if (seeders >= 5) healthColor = "text-amber-500";
                          else healthColor = "text-red-500";
                        }

                        const pubDate = new Date(download.pubDate);
                        const hoursOld = (Date.now() - pubDate.getTime()) / (1000 * 60 * 60);
                        const isNew = hoursOld <= 24;
                        const grabbedRelease = findGrabbedRelease(download, trackedReleases);
                        const grabbed = grabbedRelease ? grabbedState(grabbedRelease.status) : null;
                        const version = versionMarker(download.title, installedVersion);

                        // ── Shared: actions dropdown ────────────────────────
                        const actionsDropdown = (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-9 w-9"
                                aria-label="More options"
                              >
                                <MoreVertical className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onClick={() => {
                                  void copyToClipboard(download.link).then((succeeded) => {
                                    toast({
                                      description: succeeded
                                        ? "Link copied to clipboard"
                                        : "Copy failed",
                                      variant: succeeded ? undefined : "destructive",
                                    });
                                  });
                                }}
                              >
                                <Copy className="h-4 w-4 mr-2" />
                                Copy {isUsenet ? "NZB" : "Torrent"} Link
                              </DropdownMenuItem>

                              {(() => {
                                const compatibleDownloaders = downloaders.filter((d) =>
                                  isUsenet
                                    ? isUsenetCapableDownloaderType(d.type)
                                    : isTorrentDownloaderType(d.type)
                                );
                                if (compatibleDownloaders.length <= 1) return null;
                                return (
                                  <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                      <Download className="h-4 w-4 mr-2" />
                                      Send to downloader
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuPortal>
                                      <DropdownMenuSubContent>
                                        {compatibleDownloaders.map((d) => (
                                          <DropdownMenuItem
                                            key={d.id}
                                            onClick={() =>
                                              sendToDownloaderMutation.mutate({
                                                download,
                                                downloaderId: d.id,
                                                downloaderName: d.name,
                                              })
                                            }
                                          >
                                            {d.name}
                                          </DropdownMenuItem>
                                        ))}
                                      </DropdownMenuSubContent>
                                    </DropdownMenuPortal>
                                  </DropdownMenuSub>
                                );
                              })()}

                              <DropdownMenuItem
                                onClick={() => blacklistMutation.mutate(download)}
                                disabled={blacklistMutation.isPending}
                                className="text-destructive focus:text-destructive"
                              >
                                <Ban className="h-4 w-4 mr-2" />
                                Blacklist release
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        );

                        // ── Mobile: stacked card ────────────────────────────
                        if (isMobile) {
                          return (
                            <div
                              key={download.guid || download.link}
                              className={cn(
                                "p-3 text-sm overflow-hidden",
                                download.evaluation?.accepted === false && "opacity-60"
                              )}
                            >
                              <div className="flex items-start gap-2 min-w-0">
                                {/* Type icon */}
                                <div
                                  className={cn(
                                    "h-5 w-5 flex items-center justify-center rounded-full flex-shrink-0 mt-0.5",
                                    isUsenet ? "text-amber-500" : "text-violet-500"
                                  )}
                                >
                                  {isUsenet ? (
                                    <Newspaper className="h-4 w-4" />
                                  ) : (
                                    <Magnet className="h-4 w-4" />
                                  )}
                                </div>

                                <div className="flex-1 min-w-0 overflow-hidden">
                                  {/* Title row + actions */}
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-start gap-1.5 min-w-0">
                                        <h4 className="font-semibold text-sm leading-snug break-all line-clamp-2 min-w-0 flex-1">
                                          {download.comments ? (
                                            <a
                                              href={safeUrl(download.comments)}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="hover:underline cursor-pointer"
                                              onClick={(event) => event.stopPropagation()}
                                            >
                                              {download.title}
                                            </a>
                                          ) : (
                                            <span>{download.title}</span>
                                          )}
                                        </h4>
                                        {isNew && (
                                          <Badge
                                            variant="default"
                                            className="h-4 px-1 text-[8px] uppercase bg-blue-600 hover:bg-blue-600 flex-shrink-0 mt-0.5"
                                          >
                                            NEW
                                          </Badge>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex items-center flex-shrink-0 self-start">
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => handleDownload(download)}
                                        {...downloadButtonState(download)}
                                        className="h-9 w-9 hover:bg-primary hover:text-primary-foreground transition-all"
                                        aria-label={`Download ${download.title.replace(/[._]/g, " ")}`}
                                      >
                                        {downloadingGuid === (download.guid || download.link) ? (
                                          <Loader2 className="h-4 w-4 animate-spin" />
                                        ) : (
                                          <Download className="h-4 w-4" />
                                        )}
                                      </Button>
                                      {actionsDropdown}
                                    </div>
                                  </div>

                                  <ReleaseStatusBadges
                                    grabbed={grabbed}
                                    version={version}
                                    className="mt-1"
                                  />

                                  {/* Metadata badges */}
                                  <ReleaseMetadataBadges
                                    metadata={metadata}
                                    isUsenet={isUsenet}
                                    downloadVolumeFactor={download.downloadVolumeFactor}
                                    className="mt-1"
                                  />
                                  {download.evaluation && (
                                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                      {download.trust && (
                                        <ReleaseTrustBadge trust={download.trust} />
                                      )}
                                      <ReleaseScoreBadge evaluation={download.evaluation} />
                                      <XrelStatusBadge evaluation={download.evaluation} />
                                    </div>
                                  )}

                                  {/* Group + indexer line */}
                                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70 mt-1 min-w-0 overflow-hidden">
                                    {metadata.group && (
                                      <span className="font-bold text-foreground/50 truncate shrink-0 max-w-[120px]">
                                        {metadata.group}
                                      </span>
                                    )}
                                    {metadata.group && <span className="flex-shrink-0">•</span>}
                                    <span className="truncate">{download.indexerName}</span>
                                  </div>

                                  {/* Metrics row */}
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1.5 text-xs text-muted-foreground/70">
                                    <span className="font-mono font-bold text-foreground/70">
                                      {download.size ? formatBytes(download.size) : "—"}
                                    </span>
                                    <span>•</span>
                                    <span className={cn("flex items-center gap-0.5", healthColor)}>
                                      <Activity className="h-3 w-3" />
                                      {isUsenet
                                        ? `${download.grabs ?? 0} grabs`
                                        : download.seeders === undefined
                                          ? "Seeds unknown"
                                          : `${download.seeders} seeds`}
                                    </span>
                                    <span>•</span>
                                    <span>{formatDate(download.pubDate)}</span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        }

                        // ── Desktop: table row ──────────────────────────────
                        return (
                          <div
                            key={download.guid || download.link}
                            className={cn(
                              "p-4 text-sm hover:bg-muted/30 transition-colors group/row",
                              download.evaluation?.accepted === false && "opacity-60"
                            )}
                          >
                            <div className="flex items-center gap-4">
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <div
                                        className={cn(
                                          "h-5 w-5 flex items-center justify-center rounded-full flex-shrink-0",
                                          isUsenet ? "text-amber-500" : "text-violet-500"
                                        )}
                                      >
                                        {isUsenet ? (
                                          <Newspaper className="h-4 w-4" />
                                        ) : (
                                          <Magnet className="h-4 w-4" />
                                        )}
                                      </div>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                      {isUsenet ? "Usenet (NZB)" : "Torrent"}
                                    </TooltipContent>
                                  </Tooltip>

                                  <h4 className="font-bold text-base leading-tight break-words min-w-0">
                                    {download.comments ? (
                                      <a
                                        href={safeUrl(download.comments)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="hover:underline cursor-pointer"
                                        onClick={(event) => event.stopPropagation()}
                                      >
                                        {download.title}
                                      </a>
                                    ) : (
                                      <span>{download.title}</span>
                                    )}
                                  </h4>

                                  {isNew && (
                                    <Badge
                                      variant="default"
                                      className="h-4 px-1 text-[8px] uppercase bg-blue-600 hover:bg-blue-600"
                                    >
                                      NEW
                                    </Badge>
                                  )}

                                  <ReleaseStatusBadges
                                    grabbed={grabbed}
                                    version={version}
                                    className="flex-shrink-0"
                                  />
                                </div>

                                <ReleaseMetadataBadges
                                  metadata={metadata}
                                  isUsenet={isUsenet}
                                  downloadVolumeFactor={download.downloadVolumeFactor}
                                  className="gap-1.5"
                                />
                                {download.evaluation && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {download.trust && <ReleaseTrustBadge trust={download.trust} />}
                                    <ReleaseScoreBadge evaluation={download.evaluation} />
                                    <XrelStatusBadge evaluation={download.evaluation} />
                                  </div>
                                )}

                                <div className="flex items-center gap-2 text-[11px] text-muted-foreground/70">
                                  {metadata.group && (
                                    <span className="font-bold text-foreground/50">
                                      {metadata.group}
                                    </span>
                                  )}
                                  {metadata.group && <span>•</span>}
                                  <span>{download.indexerName}</span>
                                  {isUsenet && download.poster && (
                                    <>
                                      <span>•</span>
                                      <span
                                        className="truncate max-w-[160px]"
                                        title={download.poster}
                                      >
                                        {download.poster}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-6 md:gap-10 flex-shrink-0">
                                {resultIndexerNames.length > 1 && (
                                  <div className="min-w-[70px] text-right font-mono text-xs font-bold">
                                    {indexerPriorityMap.get(download.indexerName ?? "") ?? "—"}
                                  </div>
                                )}

                                <div className="min-w-[70px] text-right font-mono text-xs font-bold">
                                  {download.evaluation?.score ?? "—"}
                                </div>

                                <div className="min-w-[70px] text-right">
                                  <div className="text-xs font-medium">
                                    {formatDate(download.pubDate)}
                                  </div>
                                  <div className="text-xs text-muted-foreground/50">
                                    {formatAge(isUsenet ? download.age : hoursOld / 24)}
                                  </div>
                                </div>

                                <div className="min-w-[70px] text-right font-mono text-xs font-bold">
                                  {download.size ? formatBytes(download.size) : "-"}
                                </div>

                                <div
                                  className={cn(
                                    "min-w-[70px] text-right flex flex-col items-end justify-center",
                                    healthColor
                                  )}
                                >
                                  <div className="flex items-center gap-1 font-bold">
                                    <Activity className="h-3 w-3" />
                                    {isUsenet ? (
                                      (download.grabs ?? 0)
                                    ) : download.seeders === undefined ? (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <span aria-label="Seeders unknown">?</span>
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          Seeder count not reported by this source
                                        </TooltipContent>
                                      </Tooltip>
                                    ) : (
                                      download.seeders
                                    )}
                                  </div>
                                  <div className="text-xs uppercase font-bold opacity-70">
                                    {isUsenet ? "Grabs" : "Seeds"}
                                  </div>
                                  {!isUsenet && download.leechers != null && (
                                    <div className="text-[10px] text-muted-foreground/60">
                                      {download.leechers}L
                                    </div>
                                  )}
                                </div>

                                <div className="w-[80px] flex items-center justify-end gap-1">
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => handleDownload(download)}
                                    {...downloadButtonState(download)}
                                    className="h-9 w-9 hover:bg-primary hover:text-primary-foreground transition-all"
                                    aria-label={`Download ${download.title.replace(/[._]/g, " ")}`}
                                  >
                                    {downloadingGuid === (download.guid || download.link) ? (
                                      <Loader2 className="h-4 w-4 animate-spin" />
                                    ) : (
                                      <Download className="h-4 w-4" />
                                    )}
                                  </Button>
                                  {actionsDropdown}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

      {searchResults?.errors && searchResults.errors.length > 0 && (
        <Card className="border-destructive">
          <CardHeader>
            <CardTitle className="text-sm text-destructive">Indexer Errors</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="text-sm space-y-1">
              {searchResults.errors.map((error, index) => (
                <li key={index} className="text-muted-foreground">
                  • {error}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );

  // ─── Bundle dialog (shared) ───────────────────────────────────────────────────

  const bundleDialog = (
    <AlertDialog open={showBundleDialog} onOpenChange={setShowBundleDialog}>
      <AlertDialogContent className="max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {suggestedExtras.length > 0
              ? "Download with Updates & Extras?"
              : "Download with Updates?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {filteredCategorizedDownloads.update.length > 0
              ? `${filteredCategorizedDownloads.update.length} update(s) are available for this game. Select which updates you want to download with the main game.`
              : "Smaller extras were found for this game. Tick the ones you want with the main game."}
            {suggestedExtras.length > 0 && filteredCategorizedDownloads.update.length > 0
              ? " Smaller extras are optional and unticked."
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {filteredCategorizedDownloads.update.length > 0 && (
          <div className="my-4">
            <div className="flex items-center justify-between mb-2">
              <div className="text-sm font-semibold">Available Updates:</div>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={selectAllUpdates}
                  className="h-7 text-xs"
                >
                  Select All
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={deselectAllUpdates}
                  className="h-7 text-xs"
                >
                  Deselect All
                </Button>
              </div>
            </div>
            <div className="border rounded-md">
              <ScrollArea className="h-[300px]">
                <div className="p-3 space-y-3">
                  {filteredCategorizedDownloads.update.map((update, index) => (
                    <div
                      key={releaseKey(update)}
                      className="flex items-start gap-3 p-2 rounded hover:bg-muted/50 transition-colors"
                    >
                      <Checkbox
                        id={`update-${index}`}
                        checked={selectedUpdateKeys.has(releaseKey(update))}
                        disabled={isUnsupportedRelease(update)}
                        title={isUnsupportedRelease(update) ? UNSUPPORTED_RELEASE_TITLE : undefined}
                        onCheckedChange={() => toggleUpdateSelection(update)}
                        className="mt-1"
                      />
                      <label htmlFor={`update-${index}`} className="flex-1 cursor-pointer text-sm">
                        <div className="font-medium flex flex-wrap items-center gap-2">
                          {update.title}
                          {update.trust && <ReleaseTrustBadge trust={update.trust} />}
                        </div>
                        <div className="text-xs text-muted-foreground flex items-center gap-2 mt-1">
                          {update.size && <span>{formatBytes(update.size)}</span>}
                          {update.seeders !== undefined && (
                            <>
                              <span>•</span>
                              <span className="text-green-600">{update.seeders} seeders</span>
                            </>
                          )}
                        </div>
                      </label>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
            <div className="text-xs text-muted-foreground mt-2">
              {selectedUpdateCount} of {filteredCategorizedDownloads.update.length} updates selected
            </div>
          </div>
        )}

        {suggestedExtras.length > 0 && (
          <div className="mb-4">
            <div className="text-sm font-semibold mb-2">
              Optional extras (up to {bundleExtraMaxPercent}% of the game's size):
            </div>
            <div className="border rounded-md p-3 space-y-3 max-h-[200px] overflow-y-auto">
              {suggestedExtras.map((extra) => {
                const key = releaseKey(extra);
                const id = `extra-${key}`;
                return (
                  <div
                    key={key}
                    className="flex items-start gap-3 p-2 rounded hover:bg-muted/50 transition-colors"
                  >
                    <Checkbox
                      id={id}
                      checked={selectedExtraKeys.has(key)}
                      onCheckedChange={() => toggleExtraSelection(key)}
                      className="mt-1"
                    />
                    <label htmlFor={id} className="flex-1 cursor-pointer text-sm">
                      <div className="font-medium flex flex-wrap items-center gap-2">
                        {extra.title}
                        {extra.trust && <ReleaseTrustBadge trust={extra.trust} />}
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {extra.size ? formatBytes(extra.size) : null}
                        {extra.size && selectedMainDownload?.size
                          ? ` • ${Math.round((extra.size / selectedMainDownload.size) * 100)}% of the game`
                          : null}
                      </div>
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: "outline" })}
            onClick={() => {
              if (isDirectDownloadMode) void handleBundleDirectDownload(false);
              else handleBundleDownload(false);
            }}
          >
            Only the main game
          </AlertDialogAction>
          <AlertDialogAction
            onClick={() => {
              if (isDirectDownloadMode) void handleBundleDirectDownload(true);
              else handleBundleDownload(true);
            }}
            disabled={selectedBundleCount === 0}
          >
            <PackagePlus className="w-4 h-4 mr-2" />
            Download with {selectedBundleCount} {selectedBundleCount === 1 ? "item" : "items"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // ─── Mobile: Drawer ───────────────────────────────────────────────────────────

  if (isMobile) {
    return (
      <>
        <Drawer open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
          <DrawerContent className="h-[95vh] flex flex-col">
            <DrawerHeader className="pt-2 pb-0 px-4 flex-shrink-0">
              <DrawerTitle className="text-base font-bold truncate">
                Download {game.title}
              </DrawerTitle>
              <DrawerDescription className="sr-only">
                Search results for torrents and NZBs matching this game.
              </DrawerDescription>
            </DrawerHeader>

            {/* Sticky search + filter */}
            <div className="flex-shrink-0 px-4 pt-3 pb-3 space-y-3 border-b border-border/50">
              {searchBar}
            </div>

            {/* Scrollable results */}
            <div className="flex-1 overflow-y-auto min-h-0 px-4 py-3">{resultsBody}</div>
          </DrawerContent>
        </Drawer>
        {bundleDialog}
      </>
    );
  }

  // ─── Desktop: Dialog ──────────────────────────────────────────────────────────

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-6xl max-h-[90vh] flex flex-col ">
          <DialogHeader className="flex-shrink-0">
            <DialogTitle>Download {game.title}</DialogTitle>
            <DialogDescription>
              Search results for torrents and NZBs matching this game.{" "}
              <span className="text-muted-foreground/80">
                Tip: Enable auto-download in Settings to automatically download new releases.
              </span>
            </DialogDescription>
          </DialogHeader>

          <div className="flex-shrink-0 mt-4">{searchBar}</div>

          <div className="flex-1 mt-4 overflow-y-auto min-h-0">
            <div className="space-y-4 pr-4">{resultsBody}</div>
          </div>
        </DialogContent>
      </Dialog>
      {bundleDialog}
    </>
  );
}

import { useState, useEffect, useMemo, useRef, lazy, Suspense } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiFetch } from "@/lib/queryClient";
import {
  formatBytes,
  formatSpeed,
  formatETA,
  getStatusBadgeVariant,
  filterDownloadsByStatus,
  shouldShowSpeedBadge,
  shouldShowETABadge,
  shouldShowRatioBadge,
  shouldShowSizeBadge,
  shouldShowPeersBadge,
  shouldShowTorrentMetrics,
  shouldShowUsenetMetrics,
  shouldShowRepairStatus,
  shouldShowUnpackStatus,
  formatRepairStatus,
  formatUnpackStatus,
  formatAge,
  getDownloadTypeColor,
  type DownloadStatusType,
  type DownloadType,
} from "@/lib/downloads-utils";
import type { GameStatus } from "@shared/schema";
import {
  Play,
  Pause,
  Trash2,
  MoreHorizontal,
  RefreshCw,
  Info,
  Download,
  Copy,
  Newspaper,
  Tag,
  ScanLine,
  Link2,
  Search,
  X,
  ArrowUp,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import DownloadDetailsModal from "@/components/DownloadDetailsModal";
const ClaimDownloadModal = lazy(() => import("@/components/ClaimDownloadModal"));
const ClaimBatchModal = lazy(() => import("@/components/ClaimBatchModal"));

interface DownloadStatus {
  id: string;
  name: string;
  status: DownloadStatusType;
  progress: number; // 0-100
  downloadSpeed?: number; // bytes per second
  uploadSpeed?: number; // bytes per second
  eta?: number; // seconds
  size?: number; // total bytes
  downloaded?: number; // bytes downloaded
  seeders?: number;
  leechers?: number;
  ratio?: number;
  error?: string;
  downloaderId: string;
  downloaderName: string;
  // Download type and Usenet-specific fields
  downloadType?: DownloadType;
  repairStatus?: "good" | "repairing" | "failed";
  unpackStatus?: "unpacking" | "completed" | "failed";
  age?: number;
  grabs?: number;
  // Questarr tracking fields
  trackedByQuestarr?: boolean;
  gameStatus?: GameStatus;
  downloaderCategory?: string;
  /** Finished on a cloud client and kept there: fetched through a link, never imported. */
  linkOnly?: boolean;
}

interface DownloaderError {
  downloaderId: string;
  downloaderName: string;
  error: string;
}

interface DownloadsResponse {
  downloads: DownloadStatus[];
  errors: DownloaderError[];
}

const ACTIVE_DOWNLOAD_STATUSES: DownloadStatusType[] = [
  "downloading",
  "paused",
  "repairing",
  "unpacking",
];

const STATUS_ORDER: DownloadStatusType[] = [
  "downloading",
  "repairing",
  "unpacking",
  "seeding",
  "completed",
  "paused",
  "error",
];

const STATUS_COLORS: Record<DownloadStatusType, string> = {
  downloading: "text-blue-400",
  seeding: "text-green-400",
  completed: "text-green-600",
  paused: "text-yellow-400",
  error: "text-red-400",
  repairing: "text-orange-400",
  unpacking: "text-purple-400",
};

/** Phone: filter tabs reach the 40 px touch size the rest of the page uses (desktop keeps the compact tabs). */
const TOUCH_TAB = "max-md:min-h-10 max-md:min-w-10";

export default function Downloads() {
  const { toast } = useToast();
  const hasShownErrorsRef = useRef<Set<string>>(new Set());
  const [selectedDownload, setSelectedDownload] = useState<DownloadStatus | null>(null);
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<DownloadStatusType | "all">("all");
  const [typeFilter, setTypeFilter] = useState<DownloadType | "all">("all");
  const [questarrFilter, setQuestarrFilter] = useState<"all" | "questarr">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [claimTarget, setClaimTarget] = useState<DownloadStatus | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);

  const {
    data: downloadsData,
    isLoading,
    refetch,
  } = useQuery<DownloadsResponse>({
    queryKey: ["/api/downloads"],
    refetchInterval: 30_000,
  });

  const { data: importConfig } = useQuery<{ enablePostProcessing: boolean }>({
    queryKey: ["/api/imports/config"],
  });

  const downloads = useMemo(() => downloadsData?.downloads || [], [downloadsData?.downloads]);

  // Memoize errors to avoid recreating array on every render
  const errors = useMemo(() => downloadsData?.errors || [], [downloadsData?.errors]);

  // Filter downloads based on selected status and type
  const filteredDownloads = useMemo(() => {
    // ⚡ Bolt: Consolidated multiple array traversals into a single pass to optimize render performance
    const filtered: typeof downloads = [];
    const lowerQuery = searchQuery?.toLowerCase() || "";

    const statusFiltered = filterDownloadsByStatus(downloads, statusFilter);

    for (const d of statusFiltered) {
      // Type filter
      if (typeFilter !== "all" && (d.downloadType || "torrent") !== typeFilter) {
        continue;
      }

      // Questarr filter
      if (questarrFilter === "questarr" && !d.trackedByQuestarr) {
        continue;
      }

      // Search filter
      if (lowerQuery && !d.name.toLowerCase().includes(lowerQuery)) {
        continue;
      }

      filtered.push(d);
    }

    return filtered;
  }, [downloads, statusFilter, typeFilter, questarrFilter, searchQuery]);

  // Collect unique active category filters from downloaders for the banner
  const categoryBannerEntries = useMemo(() => {
    const seen = new Map<string, { name: string; category: string }>(); // downloaderId → {name, category}
    for (const d of downloads) {
      if (d.downloaderCategory && !seen.has(d.downloaderId)) {
        seen.set(d.downloaderId, { name: d.downloaderName, category: d.downloaderCategory });
      }
    }
    return Array.from(seen.values());
  }, [downloads]);

  // Show toast notifications for downloader errors
  // Only show each error once per session to avoid spam
  useEffect(() => {
    if (errors.length === 0) {
      hasShownErrorsRef.current = new Set();
    } else {
      const currentErrorKeys = new Set(errors.map((e) => `${e.downloaderId}-${e.error}`));
      // Remove resolved errors from tracking
      Array.from(hasShownErrorsRef.current).forEach((key) => {
        if (!currentErrorKeys.has(key)) {
          hasShownErrorsRef.current.delete(key);
        }
      });
      // Show new errors
      errors.forEach((error) => {
        const errorKey = `${error.downloaderId}-${error.error}`;
        if (!hasShownErrorsRef.current.has(errorKey)) {
          toast({
            title: `Downloader Error: ${error.downloaderName}`,
            description: error.error,
            variant: "destructive",
          });
          hasShownErrorsRef.current.add(errorKey);
        }
      });
    }
  }, [errors, toast]);

  const handleShowDetails = (download: DownloadStatus) => {
    setSelectedDownload(download);
    setDetailsModalOpen(true);
  };

  const invalidateDownloadCaches = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/downloads"] });
    queryClient.invalidateQueries({ queryKey: ["/api/downloads/summary"] });
  };

  const pauseMutation = useMutation({
    mutationFn: async ({
      downloaderId,
      downloadId,
    }: {
      downloaderId: string;
      downloadId: string;
    }) => {
      const response = await apiFetch(
        `/api/downloaders/${downloaderId}/downloads/${downloadId}/pause`,
        { method: "POST" }
      );
      if (!response.ok) throw new Error("Failed to pause download");
      return response.json();
    },
    onSuccess: (result) => {
      if (result.success) {
        toast({ title: "Download paused" });
        invalidateDownloadCaches();
      } else {
        toast({ title: result.message || "Failed to pause download", variant: "destructive" });
      }
    },
    onError: () => {
      toast({ title: "Failed to pause download", variant: "destructive" });
    },
  });

  const resumeMutation = useMutation({
    mutationFn: async ({
      downloaderId,
      downloadId,
    }: {
      downloaderId: string;
      downloadId: string;
    }) => {
      const response = await apiFetch(
        `/api/downloaders/${downloaderId}/downloads/${downloadId}/resume`,
        { method: "POST" }
      );
      if (!response.ok) throw new Error("Failed to resume download");
      return response.json();
    },
    onSuccess: (result) => {
      if (result.success) {
        toast({ title: "Download resumed" });
        invalidateDownloadCaches();
      } else {
        toast({ title: result.message || "Failed to resume download", variant: "destructive" });
      }
    },
    onError: () => {
      toast({ title: "Failed to resume download", variant: "destructive" });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async ({
      downloaderId,
      downloadId,
      deleteFiles,
    }: {
      downloaderId: string;
      downloadId: string;
      deleteFiles: boolean;
    }) => {
      const response = await apiFetch(
        `/api/downloaders/${downloaderId}/downloads/${downloadId}?deleteFiles=${deleteFiles}`,
        { method: "DELETE" }
      );
      if (!response.ok) throw new Error("Failed to remove download");
      return response.json();
    },
    onSuccess: (result) => {
      if (result.success) {
        toast({ title: "Download removed" });
        invalidateDownloadCaches();
      } else {
        toast({ title: result.message || "Failed to remove download", variant: "destructive" });
      }
    },
    onError: () => {
      toast({ title: "Failed to remove download", variant: "destructive" });
    },
  });

  const [linkBusyId, setLinkBusyId] = useState<string | null>(null);

  // Links are short-lived, so one is requested each time rather than stored.
  const requestDownloadLink = async (download: DownloadStatus): Promise<string | null> => {
    setLinkBusyId(download.id);
    try {
      const res = await apiFetch(
        `/api/downloaders/${download.downloaderId}/downloads/${encodeURIComponent(download.id)}/link`
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Could not get a download link");
      }
      return ((await res.json()) as { url: string }).url;
    } catch (error) {
      toast({
        title: "Download link unavailable",
        description: error instanceof Error ? error.message : "Could not get a download link",
        variant: "destructive",
      });
      return null;
    } finally {
      setLinkBusyId(null);
    }
  };

  const handleOpenLink = async (download: DownloadStatus) => {
    // The tab is opened from the click itself: after the request the browser may no longer
    // treat it as a user action and block the popup.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const url = await requestDownloadLink(download);
    if (!url) {
      tab?.close();
      return;
    }
    if (tab) tab.location.href = url;
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleCopyLink = async (download: DownloadStatus) => {
    // Handing the clipboard a pending value keeps the write tied to the click (Safari rejects
    // a write made after an await); older browsers fall back to writing once the link is known.
    const link = { url: null as string | null };
    const pending = requestDownloadLink(download).then((url) => {
      link.url = url;
      if (!url) throw new Error("No link");
      return new Blob([url], { type: "text/plain" });
    });
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": pending })]);
      } else {
        await pending;
        await navigator.clipboard.writeText(link.url ?? "");
      }
      toast({ title: "Link copied", description: "The download link is on your clipboard." });
    } catch {
      await pending.catch(() => undefined);
      // No link means the request already explained why; otherwise show it for manual copy.
      if (link.url) toast({ title: "Copy failed", description: link.url });
    }
  };

  const handlePause = (download: DownloadStatus) => {
    pauseMutation.mutate({
      downloaderId: download.downloaderId,
      downloadId: download.id,
    });
  };

  const handleResume = (download: DownloadStatus) => {
    resumeMutation.mutate({
      downloaderId: download.downloaderId,
      downloadId: download.id,
    });
  };

  const handleRemove = (download: DownloadStatus, deleteFiles = false) => {
    removeMutation.mutate({
      downloaderId: download.downloaderId,
      downloadId: download.id,
      deleteFiles,
    });
  };

  // Group downloads by downloader for the summary section
  const downloaderSummaries = useMemo(() => {
    const map = new Map<
      string,
      { name: string; counts: Partial<Record<DownloadStatusType, number>> }
    >();
    for (const d of filteredDownloads) {
      if (!map.has(d.downloaderId)) {
        map.set(d.downloaderId, { name: d.downloaderName, counts: {} });
      }
      const entry = map.get(d.downloaderId)!;
      entry.counts[d.status] = (entry.counts[d.status] ?? 0) + 1;
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredDownloads]);

  if (isLoading) {
    return (
      <div className="h-full overflow-auto p-4 md:p-6" data-testid="loading-downloads">
        {/* Header */}
        <div className="flex justify-between items-center mb-6">
          <div className="space-y-1.5">
            <Skeleton className="h-7 w-36" />
            <Skeleton className="h-4 w-56" />
          </div>
          <Skeleton className="h-8 w-8 md:w-24" />
        </div>
        {/* Filter row */}
        <div className="flex gap-3 mb-6">
          <Skeleton className="h-10 md:h-8 w-full md:w-48" />
          <Skeleton className="h-8 w-48 hidden md:block" />
        </div>
        {/* Download cards */}
        {[0, 1, 2].map((i) => (
          <div key={i} className="mb-4 rounded-lg border bg-card p-4 md:p-6">
            <div className="flex justify-between items-start mb-4">
              <div className="flex-1 space-y-2 mr-4">
                <Skeleton className="h-5 w-3/4" />
                <div className="flex flex-wrap gap-2">
                  <Skeleton className="h-5 w-20" />
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-5 w-16" />
                </div>
              </div>
              <Skeleton className="h-8 w-8 shrink-0" />
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <Skeleton className="h-3.5 w-14" />
                <Skeleton className="h-3.5 w-10" />
              </div>
              <Skeleton className="h-2 w-full" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Downloads</h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            Monitor and manage active downloads
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="max-md:h-10 max-md:min-w-10"
          onClick={() => refetch()}
          data-testid="button-refresh"
          aria-label="Refresh downloads"
        >
          <RefreshCw className="h-4 w-4 md:mr-2" />
          <span className="hidden md:inline">Refresh</span>
        </Button>
      </div>

      {/* Per-downloader summary */}
      {downloaderSummaries.length > 0 && (
        <div className="flex gap-3 mb-6 overflow-x-auto pb-1 md:flex-wrap md:pb-0">
          {downloaderSummaries.map((dl) => (
            <div
              key={dl.name}
              className="flex items-center gap-3 px-4 py-2 rounded-lg border bg-card text-sm shrink-0"
            >
              <span className="font-medium shrink-0">{dl.name}</span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {STATUS_ORDER.filter((s) => (dl.counts[s] ?? 0) > 0).map((s) => (
                  <button
                    key={s}
                    onClick={() => setStatusFilter(s)}
                    className={`flex items-center gap-1 hover:underline transition-colors max-md:min-h-10 ${STATUS_COLORS[s]}`}
                    aria-label={`Filter by ${s}`}
                  >
                    <span className="font-semibold">{dl.counts[s]}</span>
                    <span className="text-muted-foreground">{s}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filter row */}
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:gap-6 mb-6">
        <div className="relative w-full md:w-auto">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter downloads..."
            className="pl-9 h-10 md:h-8 w-full md:w-48 text-sm"
            aria-label="Filter downloads"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center justify-center text-muted-foreground hover:text-foreground max-md:h-10 max-md:w-10"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1 md:pb-0">
          <span className="hidden md:block text-xs font-medium text-muted-foreground uppercase tracking-wider shrink-0">
            Status
          </span>
          <Tabs
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as DownloadStatusType | "all")}
            aria-label="Filter downloads by status"
          >
            <TabsList data-testid="filter-tabs" className="max-md:h-12">
              <TabsTrigger value="all" className={TOUCH_TAB} data-testid="filter-all">
                All
              </TabsTrigger>
              <TabsTrigger
                value="downloading"
                className={`flex items-center gap-1 ${TOUCH_TAB}`}
                data-testid="filter-downloading"
              >
                <Download className="h-3 w-3" />
                <span className="md:hidden">DL</span>
                <span className="hidden md:inline">Downloading</span>
              </TabsTrigger>
              <TabsTrigger
                value="seeding"
                className={`flex items-center gap-1 ${TOUCH_TAB}`}
                data-testid="filter-seeding"
              >
                <ArrowUp className="h-3 w-3" />
                <span className="md:hidden">Seed</span>
                <span className="hidden md:inline">Seeding</span>
              </TabsTrigger>
              <TabsTrigger
                value="completed"
                className={`flex items-center gap-1 ${TOUCH_TAB}`}
                data-testid="filter-completed"
              >
                <CheckCircle2 className="h-3 w-3" />
                <span className="md:hidden">Done</span>
                <span className="hidden md:inline">Completed</span>
              </TabsTrigger>
              <TabsTrigger
                value="paused"
                className={`flex items-center gap-1 ${TOUCH_TAB}`}
                data-testid="filter-paused"
              >
                <Pause className="h-3 w-3" />
                <span className="hidden md:inline">Paused</span>
              </TabsTrigger>
              <TabsTrigger
                value="error"
                className={`flex items-center gap-1 ${TOUCH_TAB}`}
                data-testid="filter-error"
              >
                <AlertCircle className="h-3 w-3" />
                <span className="hidden md:inline">Error</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex flex-wrap items-center gap-2 md:contents">
          <div className="flex items-center gap-2">
            <span className="hidden md:inline text-xs font-medium text-muted-foreground uppercase tracking-wider shrink-0">
              Protocol
            </span>
            <Tabs
              value={typeFilter}
              onValueChange={(value) => setTypeFilter(value as DownloadType | "all")}
              aria-label="Filter downloads by protocol"
            >
              <TabsList className="max-md:h-12">
                <TabsTrigger value="all" className={TOUCH_TAB}>
                  All
                </TabsTrigger>
                <TabsTrigger value="torrent" className={TOUCH_TAB}>
                  <span className="md:hidden">Tor</span>
                  <span className="hidden md:inline">Torrents</span>
                </TabsTrigger>
                <TabsTrigger value="usenet" className={TOUCH_TAB}>
                  <span className="md:hidden">NZB</span>
                  <span className="hidden md:inline">Usenet</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <Button
            variant={questarrFilter === "questarr" ? "default" : "outline"}
            size="sm"
            className="flex items-center gap-1.5 h-10 md:h-8"
            onClick={() => setQuestarrFilter((v) => (v === "questarr" ? "all" : "questarr"))}
            aria-label={
              questarrFilter === "questarr" ? "Show all downloads" : "Show Questarr downloads only"
            }
            aria-pressed={questarrFilter === "questarr"}
            data-testid="filter-source-questarr"
          >
            <Download className="h-3 w-3" />
            Questarr only
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setBatchModalOpen(true)}
            className="ml-auto flex items-center gap-2 max-md:h-10"
            aria-label="Scan unlinked downloads"
          >
            <ScanLine className="h-4 w-4" />
            <span className="sm:hidden">Scan</span>
            <span className="hidden sm:inline">Scan Unlinked</span>
          </Button>
        </div>
      </div>

      {/* Category filter banner */}
      {categoryBannerEntries.length > 0 && (
        <div
          className="flex items-center gap-2 mb-4 px-3 py-2 rounded-md bg-muted/50 text-muted-foreground text-sm"
          data-testid="category-filter-banner"
          role="status"
          aria-live="polite"
        >
          <Tag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Category filter active —{" "}
            {categoryBannerEntries.map(({ name, category }) => `${name}: "${category}"`).join(", ")}
          </span>
        </div>
      )}

      <div className="grid gap-4">
        {filteredDownloads.length > 0 ? (
          filteredDownloads.map((download) => (
            <Card
              key={`${download.downloaderId}-${download.id}`}
              data-testid={`card-download-${download.id}`}
            >
              <CardHeader>
                <div className="flex justify-between items-start">
                  <div className="flex-1 min-w-0">
                    <CardTitle className="text-base sm:text-lg leading-tight line-clamp-2 sm:line-clamp-none break-words">
                      {download.name}
                    </CardTitle>
                    <CardDescription className="mt-2">
                      {/* Mobile: status + type + the most relevant active metric */}
                      <div className="flex flex-wrap gap-1.5 sm:hidden">
                        {download.downloadSpeed !== undefined &&
                          shouldShowSpeedBadge(download.downloadSpeed) && (
                            <Badge variant="outline">↓ {formatSpeed(download.downloadSpeed)}</Badge>
                          )}
                        {download.eta !== undefined && shouldShowETABadge(download.eta) && (
                          <Badge variant="outline">{formatETA(download.eta)}</Badge>
                        )}
                        {!shouldShowSpeedBadge(download.downloadSpeed) &&
                          download.size !== undefined &&
                          shouldShowSizeBadge(download.size) && (
                            <Badge variant="outline">{formatBytes(download.size)}</Badge>
                          )}
                        {!shouldShowSpeedBadge(download.downloadSpeed) &&
                          download.ratio !== undefined &&
                          shouldShowRatioBadge(download.ratio) &&
                          shouldShowTorrentMetrics(download) && (
                            <Badge variant="outline">{download.ratio.toFixed(2)}</Badge>
                          )}
                        <Badge
                          variant={getStatusBadgeVariant(download.status)}
                          className="capitalize"
                          aria-label={`Status: ${download.status}`}
                        >
                          {download.status}
                        </Badge>
                        <Badge
                          className={`text-xs border-none ${getDownloadTypeColor(download.downloadType || "torrent")}`}
                        >
                          {download.downloadType === "usenet" ? "NZB" : "Torrent"}
                        </Badge>
                      </div>
                      {/* Desktop: full badge list */}
                      <div className="hidden sm:flex flex-wrap gap-2 items-center">
                        <Badge
                          variant={getStatusBadgeVariant(download.status)}
                          className="capitalize"
                          data-testid={`badge-status-${download.id}`}
                          aria-label={`Status: ${download.status}`}
                        >
                          {download.status}
                        </Badge>
                        <Badge
                          variant="outline"
                          className="capitalize"
                          data-testid={`badge-downloader-${download.id}`}
                          aria-label={`Downloader: ${download.downloaderName}`}
                        >
                          {download.downloaderName}
                        </Badge>
                        {/* Download Type Badge */}
                        <Badge
                          className={`text-xs border-none ${getDownloadTypeColor(download.downloadType || "torrent")}`}
                          data-testid={`badge-type-${download.id}`}
                        >
                          {download.downloadType === "usenet" ? (
                            <>
                              <Newspaper className="h-3 w-3 mr-1" />
                              USENET
                            </>
                          ) : (
                            <>
                              <Download className="h-3 w-3 mr-1" />
                              TORRENT
                            </>
                          )}
                        </Badge>
                        {shouldShowSizeBadge(download.size) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-size-${download.id}`}
                            aria-label={`Downloaded ${formatBytes(download.downloaded || 0)} of ${formatBytes(download.size!)}`}
                          >
                            {formatBytes(download.downloaded || 0)} / {formatBytes(download.size!)}
                          </Badge>
                        )}
                        {/* Usenet-specific: Repair Status */}
                        {shouldShowRepairStatus(download) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-repair-${download.id}`}
                            aria-label={`Repair: ${formatRepairStatus(download.repairStatus!)}`}
                          >
                            Repair: {formatRepairStatus(download.repairStatus!)}
                          </Badge>
                        )}
                        {/* Usenet-specific: Unpack Status */}
                        {shouldShowUnpackStatus(download) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-unpack-${download.id}`}
                            aria-label={`Unpack: ${formatUnpackStatus(download.unpackStatus!)}`}
                          >
                            Unpack: {formatUnpackStatus(download.unpackStatus!)}
                          </Badge>
                        )}
                        {shouldShowSpeedBadge(download.downloadSpeed) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-download-speed-${download.id}`}
                            aria-label={`Download speed: ${formatSpeed(download.downloadSpeed!)}`}
                          >
                            ↓ {formatSpeed(download.downloadSpeed!)}
                          </Badge>
                        )}
                        {shouldShowSpeedBadge(download.uploadSpeed) &&
                          shouldShowTorrentMetrics(download) && (
                            <Badge
                              variant="outline"
                              data-testid={`badge-upload-speed-${download.id}`}
                              aria-label={`Upload speed: ${formatSpeed(download.uploadSpeed!)}`}
                            >
                              ↑ {formatSpeed(download.uploadSpeed!)}
                            </Badge>
                          )}
                        {shouldShowETABadge(download.eta) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-eta-${download.id}`}
                            aria-label={`Estimated time remaining: ${formatETA(download.eta!)}`}
                          >
                            ETA: {formatETA(download.eta!)}
                          </Badge>
                        )}
                        {/* Torrent-specific: Peers */}
                        {shouldShowPeersBadge(download.seeders) &&
                          shouldShowTorrentMetrics(download) && (
                            <Badge
                              variant="outline"
                              data-testid={`badge-peers-${download.id}`}
                              aria-label={`${download.seeders} seeders, ${download.leechers || 0} leechers`}
                            >
                              {download.seeders}↑ / {download.leechers || 0}↓
                            </Badge>
                          )}
                        {/* Usenet-specific: Age */}
                        {download.age !== undefined && shouldShowUsenetMetrics(download) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-age-${download.id}`}
                            aria-label={`Age: ${formatAge(download.age)}`}
                          >
                            Age: {formatAge(download.age)}
                          </Badge>
                        )}
                        {/* Usenet-specific: Grabs */}
                        {download.grabs !== undefined && shouldShowUsenetMetrics(download) && (
                          <Badge
                            variant="outline"
                            data-testid={`badge-grabs-${download.id}`}
                            aria-label={`${download.grabs} grabs`}
                          >
                            {download.grabs} grabs
                          </Badge>
                        )}
                        {shouldShowRatioBadge(download.ratio) &&
                          shouldShowTorrentMetrics(download) && (
                            <Badge
                              variant="outline"
                              data-testid={`badge-ratio-${download.id}`}
                              aria-label={`Share ratio: ${download.ratio?.toFixed(2) ?? "0.00"}`}
                            >
                              Ratio: {download.ratio?.toFixed(2) ?? "0.00"}
                            </Badge>
                          )}
                        {importConfig?.enablePostProcessing &&
                          !download.linkOnly &&
                          download.gameStatus === "owned" && (
                            <Badge
                              className="text-xs bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                              data-testid={`badge-imported-${download.id}`}
                              aria-label="Files have been imported to your library"
                              title="Files have been imported to your library"
                            >
                              Imported
                            </Badge>
                          )}
                      </div>
                    </CardDescription>
                  </div>
                  <div className="flex items-center space-x-2 ml-4 shrink-0">
                    {ACTIVE_DOWNLOAD_STATUSES.includes(download.status) && (
                      <>
                        {download.status === "paused" ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="outline"
                                size="icon"
                                aria-label={`Resume ${download.name || "download"}`}
                                onClick={() => handleResume(download)}
                                disabled={resumeMutation.isPending}
                                data-testid={`button-resume-${download.id}`}
                              >
                                <Play className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>Resume</p>
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="outline"
                                size="icon"
                                aria-label={`Pause ${download.name || "download"}`}
                                onClick={() => handlePause(download)}
                                disabled={pauseMutation.isPending}
                                data-testid={`button-pause-${download.id}`}
                              >
                                <Pause className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>Pause</p>
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={`Options for ${download.name || "download"}`}
                          data-testid={`button-menu-${download.id}`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        <DropdownMenuItem
                          onClick={() => handleShowDetails(download)}
                          data-testid={`button-details-${download.id}`}
                        >
                          <Info className="h-4 w-4 mr-2" />
                          View Details
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => setClaimTarget(download)}
                          data-testid={`button-link-${download.id}`}
                        >
                          <Link2 className="h-4 w-4 mr-2" />
                          Link to Game
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleRemove(download, false)}
                          data-testid={`button-remove-${download.id}`}
                        >
                          <Trash2 className="h-4 w-4 mr-2" />
                          Remove Download
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleRemove(download, true)}
                          className="text-destructive"
                          data-testid={`button-remove-files-${download.id}`}
                        >
                          <Trash2 className="h-4 w-4 mr-2" />
                          Remove & Delete Files
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {download.linkOnly && download.status === "completed" ? (
                  <div className="space-y-2">
                    <p
                      className="text-sm text-muted-foreground"
                      data-testid={`text-link-hint-${download.id}`}
                    >
                      Ready at your download provider. Questarr does not save these files for you:
                      use Download or Copy link to fetch them.
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button
                        className="min-h-11 flex-1 sm:flex-none"
                        onClick={() => handleOpenLink(download)}
                        disabled={linkBusyId === download.id}
                        aria-label={`Download ${download.name || "files"} from the cloud`}
                        data-testid={`button-download-link-${download.id}`}
                      >
                        <Download className="h-4 w-4 mr-2" />
                        Download
                      </Button>
                      <Button
                        variant="outline"
                        className="min-h-11 flex-1 sm:flex-none"
                        onClick={() => handleCopyLink(download)}
                        disabled={linkBusyId === download.id}
                        aria-label={`Copy download link for ${download.name || "files"}`}
                        data-testid={`button-copy-link-${download.id}`}
                      >
                        <Copy className="h-4 w-4 mr-2" />
                        Copy link
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span data-testid={`text-progress-label-${download.id}`}>Progress</span>
                      <span data-testid={`text-progress-value-${download.id}`}>
                        {download.progress.toFixed(1)}%
                      </span>
                    </div>
                    <Progress
                      value={download.progress}
                      className="h-2"
                      aria-label={`Download progress: ${download.progress.toFixed(1)}%`}
                      data-testid={`progress-bar-${download.id}`}
                    />
                    {download.error && (
                      <div
                        className="text-sm text-destructive mt-2"
                        data-testid={`text-error-${download.id}`}
                      >
                        Error: {download.error}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))
        ) : (
          <Card data-testid="card-no-downloads">
            <CardHeader>
              <CardTitle data-testid="text-no-downloads-title">
                {(() => {
                  if (downloads.length === 0) return "No Active Downloads";
                  const statusLabel =
                    statusFilter === "all"
                      ? "Active"
                      : statusFilter.charAt(0).toUpperCase() + statusFilter.slice(1);
                  const typeLabel =
                    typeFilter === "all"
                      ? ""
                      : typeFilter.charAt(0).toUpperCase() + typeFilter.slice(1) + " ";
                  return `No ${statusLabel} ${typeLabel}Downloads`;
                })()}
              </CardTitle>
              <CardDescription data-testid="text-no-downloads-description">
                {(() => {
                  if (downloads.length === 0) {
                    return "Use the Search page to find and download games from your configured indexers.";
                  }
                  const activeFilters: string[] = [];
                  if (statusFilter !== "all") activeFilters.push(`Status: ${statusFilter}`);
                  if (typeFilter !== "all")
                    activeFilters.push(
                      `Protocol: ${typeFilter.charAt(0).toUpperCase() + typeFilter.slice(1)}`
                    );
                  const filterText =
                    activeFilters.length > 0 ? ` (${activeFilters.join(", ")})` : "";
                  return `No downloads match the current filters${filterText}. Try adjusting the filters.`;
                })()}
              </CardDescription>
            </CardHeader>
          </Card>
        )}
      </div>

      {/* Download Details Modal */}
      {selectedDownload &&
        (() => {
          const liveSelectedDownload =
            downloads.find(
              (d) =>
                d.downloaderId === selectedDownload.downloaderId && d.id === selectedDownload.id
            ) ?? selectedDownload;
          return (
            <DownloadDetailsModal
              downloaderId={liveSelectedDownload.downloaderId}
              downloadId={liveSelectedDownload.id}
              downloadName={liveSelectedDownload.name}
              open={detailsModalOpen}
              onOpenChange={setDetailsModalOpen}
            />
          );
        })()}

      {/* Link to Game Modal */}
      <Suspense fallback={<div className="fixed inset-0 bg-background/80 backdrop-blur-sm" />}>
        {claimTarget && (
          <ClaimDownloadModal
            download={claimTarget}
            open={!!claimTarget}
            onOpenChange={(v) => {
              if (!v) setClaimTarget(null);
            }}
          />
        )}
      </Suspense>

      {/* Batch Scan Modal */}
      <Suspense fallback={<div className="fixed inset-0 bg-background/80 backdrop-blur-sm" />}>
        <ClaimBatchModal open={batchModalOpen} onOpenChange={setBatchModalOpen} />
      </Suspense>
    </div>
  );
}

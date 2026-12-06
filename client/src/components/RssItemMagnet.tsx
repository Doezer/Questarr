import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Magnet } from "lucide-react";
import type { Downloader, Game, RssFeedItem } from "@shared/schema";
import { isTorrentDownloaderType } from "@shared/downloader-types";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/**
 * Sends the magnet link of a feed item (FitGirl publishes one per repack) to the torrent client.
 * When the item was matched to a game in the library, the download is tracked against it.
 */
export default function RssItemMagnet({ item }: Readonly<{ item: RssFeedItem }>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const magnet = item.magnetLink;

  const gamesQuery = useQuery<Game[]>({
    queryKey: ["/api/games"],
    enabled: !!magnet,
  });
  const { data: downloaders = [] } = useQuery<Downloader[]>({
    queryKey: ["/api/downloaders/enabled"],
    enabled: !!magnet,
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      // A matched item is tracked against its library game: wait for the games to be known
      // (the query is retried here when it failed) rather than sending it untracked.
      let game: Game | undefined;
      if (item.igdbGameId) {
        const loaded = gamesQuery.data ?? (await gamesQuery.refetch()).data;
        if (!loaded) throw new Error("Could not load your library, try again");
        game = loaded.find((g) => g.igdbId === item.igdbGameId);
      }
      const response = await apiRequest("POST", "/api/downloads", {
        url: magnet,
        title: item.title,
        downloadType: "torrent",
        ...(game ? { gameId: game.id } : {}),
      });
      return (await response.json()) as { success?: boolean; error?: string };
    },
    onSuccess: (result) => {
      if (result.success === false) {
        toast({ title: "Download failed", description: result.error, variant: "destructive" });
        return;
      }
      toast({ title: "Sent to your torrent client", description: item.title });
      queryClient.invalidateQueries({ queryKey: ["/api/downloads"] });
      // A tracked download changes the game's status and download history
      queryClient.invalidateQueries({
        predicate: (query) =>
          typeof query.queryKey[0] === "string" && query.queryKey[0].startsWith("/api/games"),
      });
    },
    onError: (error: Error) => {
      toast({ title: "Download failed", description: error.message, variant: "destructive" });
    },
  });

  if (!magnet) return null;

  const hasTorrentClient = downloaders.some((d) => isTorrentDownloaderType(d.type));
  const reason = hasTorrentClient ? undefined : "Add a torrent downloader first";
  const reasonId = `rss-magnet-reason-${item.id}`;

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        // aria-disabled (not disabled) keeps the button focusable so its reason can be read.
        aria-disabled={reason !== undefined || sendMutation.isPending}
        aria-describedby={reason ? reasonId : undefined}
        title={reason}
        onClick={() => {
          if (!reason && !sendMutation.isPending) sendMutation.mutate();
        }}
        aria-label={`Send the magnet link of ${item.title} to your torrent client`}
        data-testid={`button-rss-magnet-${item.id}`}
      >
        <Magnet className="h-4 w-4" aria-hidden="true" />
        Magnet
      </Button>
      {reason && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );
}

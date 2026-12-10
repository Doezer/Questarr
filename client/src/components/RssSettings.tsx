import { lazy, Suspense, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { RssFeed, InsertRssFeed } from "@shared/schema";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Plus, Trash, Settings, SlidersHorizontal, CheckCircle, AlertCircle } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

const FeedMappingDialog = lazy(() => import("./FeedMappingDialog"));

export default function RssSettings() {
  const [isOpen, setIsOpen] = useState(false);
  const [mappingFeed, setMappingFeed] = useState<RssFeed | null>(null);
  // The button that opened the mapping dialog: focus goes back to it when the dialog closes.
  const mappingOpener = useRef<HTMLElement | null>(null);
  const [newFeedUrl, setNewFeedUrl] = useState("");
  const [newFeedName, setNewFeedName] = useState("");
  const [newFeedLinks, setNewFeedLinks] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: feeds } = useQuery<RssFeed[]>({
    queryKey: ["/api/rss/feeds"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/rss/feeds");
      return res.json();
    },
  });

  const addFeedMutation = useMutation({
    mutationFn: async (feed: InsertRssFeed) => {
      await apiRequest("POST", "/api/rss/feeds", feed);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/rss/feeds"] });
      setNewFeedName("");
      setNewFeedUrl("");
      setNewFeedLinks(false);
      toast({ description: "Feed added" });
    },
    onError: () => {
      toast({ description: "Failed to add feed", variant: "destructive" });
    },
  });

  const toggleFeedMutation = useMutation({
    mutationFn: async ({
      id,
      ...changes
    }: {
      id: string;
      enabled?: boolean;
      extractLinks?: boolean;
    }) => {
      await apiRequest("PUT", `/api/rss/feeds/${id}`, changes);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/rss/feeds"] });
    },
  });

  const deleteFeedMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/rss/feeds/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/rss/feeds"] });
      toast({ description: "Feed removed" });
    },
  });

  const handleAddFeed = () => {
    if (!newFeedUrl || !newFeedName) return;
    addFeedMutation.mutate({
      name: newFeedName,
      url: newFeedUrl,
      type: "custom",
      enabled: true,
      extractLinks: newFeedLinks,
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="gap-2">
          <Settings className="h-4 w-4" />
          Manage Feeds
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>RSS Feed Management</DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          <div className="grid grid-cols-12 gap-4 items-end border-b pb-4">
            <div className="col-span-4 space-y-2">
              <Label>Feed Name</Label>
              <Input
                value={newFeedName}
                onChange={(e) => setNewFeedName(e.target.value)}
                placeholder="e.g. My Custom Feed"
              />
            </div>
            <div className="col-span-6 space-y-2">
              <Label>Feed URL</Label>
              <Input
                value={newFeedUrl}
                onChange={(e) => setNewFeedUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>
            <div className="col-span-2">
              <Button
                onClick={handleAddFeed}
                className="w-full"
                disabled={!newFeedName || !newFeedUrl}
              >
                <Plus className="h-4 w-4 mr-2" />
                Add
              </Button>
            </div>
            <div className="col-span-12 flex items-center gap-2">
              <Switch
                id="new-feed-links"
                checked={newFeedLinks}
                onCheckedChange={setNewFeedLinks}
              />
              <Label htmlFor="new-feed-links" className="text-sm font-normal">
                Items carry file-hoster download links (send them to your debrid service)
              </Label>
            </div>
          </div>

          <TooltipProvider>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Links</TableHead>
                  <TableHead>Enabled</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {feeds?.map((feed) => (
                  <TableRow key={feed.id}>
                    <TableCell>
                      {feed.status === "ok" ? (
                        <CheckCircle className="h-4 w-4 text-green-500" />
                      ) : (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              tabIndex={0}
                              role="img"
                              aria-label="Feed error"
                              className="inline-flex cursor-help focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
                            >
                              <AlertCircle className="h-4 w-4 text-red-500" aria-hidden="true" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>{feed.errorMessage || "Error"}</p>
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell className="font-medium">
                      {feed.name}
                      <div className="text-xs text-muted-foreground truncate max-w-[200px]">
                        {feed.url}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="capitalize">
                        {feed.type}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={feed.extractLinks}
                        onCheckedChange={(c) =>
                          toggleFeedMutation.mutate({ id: feed.id, extractLinks: c })
                        }
                        aria-label={`Extract download links from ${feed.name}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={feed.enabled}
                        onCheckedChange={(c) =>
                          toggleFeedMutation.mutate({ id: feed.id, enabled: c })
                        }
                        aria-label={`Enable feed ${feed.name}`}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(event) => {
                          mappingOpener.current = event.currentTarget;
                          setMappingFeed(feed);
                        }}
                        aria-label={`Map fields of feed ${feed.name}`}
                        data-testid={`button-map-feed-${feed.id}`}
                      >
                        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => deleteFeedMutation.mutate(feed.id)}
                        className="text-destructive"
                        aria-label={`Delete feed ${feed.name}`}
                        disabled={deleteFeedMutation.isPending}
                      >
                        <Trash className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {feeds?.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground">
                      No RSS feeds configured. Add one above!
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TooltipProvider>
        </div>
        {mappingFeed && (
          <Suspense fallback={null}>
            <FeedMappingDialog
              feed={mappingFeed}
              open
              onOpenChange={(next) => {
                if (!next) {
                  setMappingFeed(null);
                  // Radix has no trigger to return to here, so focus goes back explicitly.
                  const opener = mappingOpener.current;
                  requestAnimationFrame(() => opener?.focus());
                }
              }}
            />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}

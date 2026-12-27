import { useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";
import { apiRequest } from "@/lib/queryClient";
import { parseWatcharrExport, type WatcharrGameEntry } from "@shared/watcharr-import";
import { parseGrouveeExport } from "@shared/grouvee-import";
import { parseWishlistCsv, parseWishlistText } from "@/lib/wishlist-import";

type Store = "gog" | "epic" | "other";
interface ImportSummary {
  received: number;
  added: number;
  existing: number;
  notFound: number;
  truncated?: boolean;
  remaining?: number;
}

const STORE_LABELS: Record<Store, string> = { gog: "GOG", epic: "Epic Games", other: "Other" };

function summaryText(s: ImportSummary): string {
  const parts = [`${s.added} added`, `${s.existing} already in your library`];
  if (s.notFound > 0) parts.push(`${s.notFound} not found on IGDB`);
  return parts.join(", ");
}

interface WishlistImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function WishlistImportDialog({ open, onOpenChange }: WishlistImportDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [username, setUsername] = useLocalStorageState<string>("gogWishlistUsername", "");
  const [store, setStore] = useState<Store>("epic");
  const [text, setText] = useState("");
  const [result, setResult] = useState<ImportSummary | null>(null);

  const titles = useMemo(() => parseWishlistText(text), [text]);

  const onSuccess = (data: ImportSummary) => {
    setResult(data);
    void queryClient.invalidateQueries({ queryKey: ["/api/games"] });
    toast({ title: "Wishlist imported", description: summaryText(data) });
  };
  const onError = (error: Error) =>
    toast({ title: "Import failed", description: error.message, variant: "destructive" });

  const gogMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/wishlist/gog/sync", { username: username.trim() });
      return (await res.json()) as ImportSummary;
    },
    onSuccess,
    onError,
  });

  const pasteMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/wishlist/import", { store, titles });
      return (await res.json()) as ImportSummary;
    },
    onSuccess,
    onError,
  });

  const [watcharrGames, setWatcharrGames] = useState<WatcharrGameEntry[]>([]);
  const [watcharrError, setWatcharrError] = useState<string | null>(null);
  const watcharrReadGeneration = useRef(0);
  const readWatcharrFile = async (file: File | undefined) => {
    if (!file) return;
    setResult(null);
    // Importing while the replacement file is still being read would send the previous file.
    setWatcharrGames([]);
    setWatcharrError(null);
    watcharrReadGeneration.current += 1;
    const generation = watcharrReadGeneration.current;
    try {
      const { games } = parseWatcharrExport(JSON.parse(await file.text()));
      if (generation !== watcharrReadGeneration.current) return;
      setWatcharrGames(games);
      setWatcharrError(games.length === 0 ? "No games found in this export." : null);
    } catch {
      if (generation !== watcharrReadGeneration.current) return;
      setWatcharrGames([]);
      setWatcharrError("This file is not a Watcharr export (watcharr-export.json).");
    }
  };
  // Games are sent in batches the server can match against IGDB within one request.
  const sendGames = async (endpoint: string, games: WatcharrGameEntry[]) => {
    const total: ImportSummary = { received: 0, added: 0, existing: 0, notFound: 0 };
    let incomplete = false;
    for (let i = 0; i < games.length; i += 100) {
      try {
        const res = await apiRequest("POST", endpoint, { games: games.slice(i, i + 100) });
        const part = (await res.json()) as ImportSummary & {
          failed?: number;
          unfinished?: number;
        };
        total.received += part.received;
        total.added += part.added;
        total.existing += part.existing;
        total.notFound += part.notFound;
        // Entries whose lookup failed (or that the server did not reach after repeated failures)
        // are not lost: running the import again skips what is saved and retries them.
        if (part.failed || part.unfinished) incomplete = true;
        if (part.unfinished) break;
      } catch (error) {
        // Earlier batches are already saved: report them instead of losing the totals. Running
        // the import again skips what was added and continues with the rest.
        if (total.received === 0) throw error;
        incomplete = true;
        break;
      }
    }
    if (incomplete) {
      const done = total.added + total.existing + total.notFound;
      return { ...total, truncated: true, remaining: games.length - done };
    }
    return total;
  };
  const watcharrMutation = useMutation({
    mutationFn: () => sendGames("/api/watcharr/import", watcharrGames),
    onSuccess,
    onError,
  });

  const [grouveeGames, setGrouveeGames] = useState<WatcharrGameEntry[]>([]);
  const [grouveeError, setGrouveeError] = useState<string | null>(null);
  const grouveeReadGeneration = useRef(0);
  const readGrouveeFile = async (file: File | undefined) => {
    // Cancelling the picker clears the input, so the parsed games must go too.
    setResult(null);
    setGrouveeGames([]);
    setGrouveeError(null);
    grouveeReadGeneration.current += 1;
    const generation = grouveeReadGeneration.current;
    if (!file) return;
    try {
      const { games } = parseGrouveeExport(await file.text());
      if (generation !== grouveeReadGeneration.current) return;
      setGrouveeGames(games);
      setGrouveeError(games.length === 0 ? "No games found in this export." : null);
    } catch {
      if (generation !== grouveeReadGeneration.current) return;
      setGrouveeError(
        "This file is not a Grouvee export. Nothing was imported. Use the CSV from your Grouvee export page."
      );
    }
  };
  const grouveeMutation = useMutation({
    mutationFn: () => sendGames("/api/grouvee/import", grouveeGames),
    onSuccess,
    onError,
  });

  const busy =
    gogMutation.isPending ||
    pasteMutation.isPending ||
    watcharrMutation.isPending ||
    grouveeMutation.isPending;

  // A slow file read must not overwrite what the user typed or picked after it started.
  const readGeneration = useRef(0);
  const editText = (value: string) => {
    readGeneration.current += 1;
    setText(value);
  };
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    readGeneration.current += 1;
    const generation = readGeneration.current;
    const content = await file.text();
    if (generation !== readGeneration.current) return;
    // A CSV file is reduced to its title column here, so the box always holds a plain list.
    const isCsv = file.name.toLowerCase().endsWith(".csv");
    setText((isCsv ? parseWishlistCsv(content) : parseWishlistText(content)).join("\n"));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import a wishlist or list</DialogTitle>
          <DialogDescription>
            New games are added to your library. Games you already have are left as they are.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="gog" onValueChange={() => setResult(null)}>
          <TabsList className="grid h-auto w-full grid-cols-2 sm:grid-cols-4">
            <TabsTrigger value="gog">GOG profile</TabsTrigger>
            <TabsTrigger value="paste">Paste or file</TabsTrigger>
            <TabsTrigger value="watcharr">Watcharr</TabsTrigger>
            <TabsTrigger value="grouvee">Grouvee</TabsTrigger>
          </TabsList>

          <TabsContent value="gog" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="gog-username">GOG username</Label>
              <Input
                id="gog-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="your-gog-name"
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                Your GOG profile and wishlist must be public (gog.com/u/&lt;name&gt;/wishlist).
              </p>
            </div>
            <Button
              className="w-full"
              disabled={busy || !username.trim()}
              onClick={() => gogMutation.mutate()}
            >
              {gogMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Import GOG wishlist
            </Button>
          </TabsContent>

          <TabsContent value="paste" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="wishlist-store">Store</Label>
              <select
                id="wishlist-store"
                value={store}
                onChange={(e) => setStore(e.target.value as Store)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {(Object.keys(STORE_LABELS) as Store[]).map((s) => (
                  <option key={s} value={s}>
                    {STORE_LABELS[s]}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Epic has no public wishlist, so copy the titles from your Epic wishlist page.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wishlist-text">Game titles, one per line</Label>
              <Textarea
                id="wishlist-text"
                value={text}
                onChange={(e) => editText(e.target.value)}
                rows={6}
                placeholder={"Hades II\nCeleste"}
              />
              <Label
                htmlFor="wishlist-file"
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
              >
                <Upload className="h-3 w-3" /> Or load a .txt / .csv file
              </Label>
              <input
                id="wishlist-file"
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                className="sr-only"
                onChange={(e) => void readFile(e.target.files?.[0])}
              />
            </div>
            <Button
              className="w-full"
              disabled={busy || titles.length === 0 || titles.length > 200}
              onClick={() => pasteMutation.mutate()}
            >
              {pasteMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Import{" "}
              {titles.length > 0 ? `${titles.length} game${titles.length === 1 ? "" : "s"}` : ""}
            </Button>
            {titles.length > 200 && (
              <p className="text-xs text-destructive">Import at most 200 titles at a time.</p>
            )}
          </TabsContent>

          <TabsContent value="watcharr" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="watcharr-file">Watcharr export file</Label>
              <input
                id="watcharr-file"
                type="file"
                accept=".json,application/json"
                className="block w-full text-sm"
                onChange={(e) => void readWatcharrFile(e.target.files?.[0])}
              />
              <p className="text-xs text-muted-foreground">
                Export your list from your Watcharr profile. Planned games become wanted; played,
                paused and dropped games are added to your library with their status and rating.
              </p>
              {watcharrError && <p className="text-xs text-destructive">{watcharrError}</p>}
            </div>
            <Button
              className="w-full"
              disabled={busy || watcharrGames.length === 0}
              onClick={() => watcharrMutation.mutate()}
            >
              {watcharrMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Import {watcharrGames.length > 0 ? `${watcharrGames.length} games` : ""}
            </Button>
          </TabsContent>

          <TabsContent value="grouvee" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="grouvee-file">Grouvee export file</Label>
              <input
                id="grouvee-file"
                type="file"
                accept=".csv,text/csv"
                className="block w-full text-sm"
                onChange={(e) => void readGrouveeFile(e.target.files?.[0])}
              />
              <p className="text-xs text-muted-foreground">
                Export your library from your Grouvee profile as CSV. Wish List games become wanted;
                Playing, Played and dropped games keep their status, and 1-5 star ratings become
                0.5-10. Games already in your library are left as they are.
              </p>
              {grouveeError && <p className="text-xs text-destructive">{grouveeError}</p>}
            </div>
            <Button
              className="w-full"
              disabled={busy || grouveeGames.length === 0}
              onClick={() => grouveeMutation.mutate()}
            >
              {grouveeMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Import {grouveeGames.length > 0 ? `${grouveeGames.length} games` : ""}
            </Button>
          </TabsContent>
        </Tabs>

        {result && (
          <p role="status" className="text-sm">
            {result.received} received: {summaryText(result)}.
            {result.truncated && (
              <>
                {" "}
                {result.remaining} more wishlist games are left; run the import again to continue.
              </>
            )}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

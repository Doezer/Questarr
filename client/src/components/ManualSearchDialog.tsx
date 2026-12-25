import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Plus } from "lucide-react";
import { apiFetch, throwIfResNotOk } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ManualSearchResult {
  identifier: string;
  title: string;
  pageUrl: string;
}

/** Searches the Internet Archive for manuals of the game and imports the chosen one. */
export default function ManualSearchDialog({
  gameId,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: Readonly<{
  gameId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Lets the caller put focus back on the button that opened the dialog. */
  onCloseAutoFocus?: (event: Event) => void;
}>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const searchQuery = useQuery<{ results: ManualSearchResult[] }>({
    queryKey: [`/api/games/${gameId}/manuals/search`],
    enabled: open,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const results = searchQuery.data?.results ?? [];

  const importMutation = useMutation({
    mutationFn: async (identifier: string) => {
      const res = await apiFetch(`/api/games/${gameId}/manuals/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier }),
      });
      await throwIfResNotOk(res);
      return res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [`/api/games/${gameId}/manuals`] });
      toast({ description: "Manual added" });
      onOpenChange(false);
    },
    onError: () => toast({ description: "Failed to import the manual", variant: "destructive" }),
  });

  function renderResults() {
    if (searchQuery.isPending) {
      return (
        <output className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Searching the Internet Archive…
        </output>
      );
    }
    if (searchQuery.isError) {
      return (
        <div role="alert" className="space-y-2 text-sm">
          <p>Could not search the Internet Archive.</p>
          <Button variant="outline" size="sm" onClick={() => void searchQuery.refetch()}>
            Retry
          </Button>
        </div>
      );
    }
    if (results.length === 0) {
      return <p className="text-sm text-muted-foreground">No manuals found for this game.</p>;
    }
    return (
      <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
        {results.map((result) => (
          <li
            key={result.identifier}
            className="flex items-center gap-2 rounded-md border border-border p-2"
          >
            <span className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-medium">
              {result.title}
            </span>
            <a
              href={result.pageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md hover:bg-accent"
              aria-label={`Open ${result.title} on archive.org`}
            >
              <ExternalLink className="h-4 w-4" />
            </a>
            <Button
              variant="outline"
              size="sm"
              className="h-11 shrink-0 gap-1.5"
              aria-label={`Add ${result.title}`}
              onClick={() => importMutation.mutate(result.identifier)}
              disabled={importMutation.isPending}
            >
              {importMutation.isPending && importMutation.variables === result.identifier ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Add
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Find a manual</DialogTitle>
          <DialogDescription>
            Results come from the Internet Archive and are uploaded by its users, so check the title
            before adding one. Only the game title is sent.
          </DialogDescription>
        </DialogHeader>
        {renderResults()}
      </DialogContent>
    </Dialog>
  );
}

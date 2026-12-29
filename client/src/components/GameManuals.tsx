import { lazy, Suspense, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Loader2, Pencil, Search, Trash2, Upload } from "lucide-react";
import { apiFetch, apiRequest, throwIfResNotOk } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const ManualViewer = lazy(() => import("./ManualViewer"));
const BookletViewer = lazy(() => import("./BookletViewer"));
const ManualSearchDialog = lazy(() => import("./ManualSearchDialog"));

interface GameManualItem {
  id: string;
  title: string;
  fileSize: number;
  createdAt: string | null;
  url: string;
}

export function formatManualSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

/** PDF manuals for a game: upload, list, delete and read them in a booklet viewer. */
export default function GameManuals({
  gameId,
  gameTitle = "Game",
}: Readonly<{ gameId: string; gameTitle?: string }>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = [`/api/games/${gameId}/manuals`];
  const manualsQuery = useQuery<GameManualItem[]>({ queryKey });
  const manuals = manualsQuery.data ?? [];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [openManual, setOpenManual] = useState<GameManualItem | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [bookletOpen, setBookletOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<GameManualItem | null>(null);
  const [renaming, setRenaming] = useState<GameManualItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // The dialogs are mounted on demand, so Radix has no trigger to return focus to.
  const openerRef = useRef<HTMLElement | null>(null);
  const returnFocus = (event: Event) => {
    event.preventDefault();
    openerRef.current?.focus();
  };

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await apiFetch(`/api/games/${gameId}/manuals`, {
        method: "POST",
        body: formData,
      });
      await throwIfResNotOk(res);
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: () => toast({ description: "Failed to upload the manual", variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/games/${gameId}/manuals/${id}`);
    },
    onSuccess: () => {
      toast({ description: "Manual deleted" });
      return queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast({ description: "Failed to delete the manual", variant: "destructive" }),
  });

  const renameMutation = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      await apiRequest("PATCH", `/api/games/${gameId}/manuals/${id}`, { title });
    },
    onSuccess: () => {
      setRenaming(null);
      return queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast({ description: "Failed to rename the manual", variant: "destructive" }),
  });

  const submitRename = (event: React.FormEvent) => {
    event.preventDefault();
    const title = renameValue.trim();
    if (renaming && title) renameMutation.mutate({ id: renaming.id, title });
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) uploadMutation.mutate(file);
  };

  function renderList() {
    if (manualsQuery.isPending) {
      return <output className="block text-sm text-muted-foreground">Loading manuals…</output>;
    }
    if (manualsQuery.isError) {
      return (
        <div role="alert" className="space-y-2 text-sm">
          <p>Could not load your manuals.</p>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            onClick={() => void manualsQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      );
    }
    if (manuals.length === 0)
      return <p className="text-sm text-muted-foreground">No manuals yet.</p>;
    return (
      <ul className="space-y-2">
        {manuals.map((manual) => (
          <li
            key={manual.id}
            className="flex items-center gap-2 rounded-md border border-border p-2"
          >
            <button
              type="button"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
              onClick={(event) => {
                openerRef.current = event.currentTarget;
                setOpenManual(manual);
              }}
            >
              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{manual.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatManualSize(manual.fileSize)}
              </span>
            </button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              aria-label={`Rename ${manual.title}`}
              onClick={(event) => {
                openerRef.current = event.currentTarget;
                setRenameValue(manual.title);
                setRenaming(manual);
              }}
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Delete ${manual.title}`}
              onClick={(event) => {
                openerRef.current = event.currentTarget;
                setPendingDelete(manual);
              }}
              disabled={deleteMutation.isPending}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-label="Manuals">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold">
          <BookOpen className="h-4 w-4" />
          Manuals
        </h3>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-1.5 sm:min-h-8"
            onClick={(event) => {
              openerRef.current = event.currentTarget;
              setSearchOpen(true);
            }}
          >
            <Search className="h-3.5 w-3.5" />
            Find manual
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-1.5 sm:min-h-8"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadMutation.isPending}
          >
            {uploadMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            Upload PDF
          </Button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={handleFileSelected}
          aria-label="Upload manual"
        />
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        PDF · up to 40 MB per file · stored on your server.
      </p>
      <button
        type="button"
        className="mb-2 flex min-h-11 w-full items-center gap-2 rounded-md border border-border p-2 text-left"
        onClick={(event) => {
          openerRef.current = event.currentTarget;
          setBookletOpen(true);
        }}
      >
        <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">Game booklet</span>
        <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
          Generated
        </span>
      </button>
      {renderList()}
      <AlertDialog open={pendingDelete !== null} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent onCloseAutoFocus={returnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this manual?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.title} will be removed from your server. An uploaded PDF cannot be
              restored.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11"
              onClick={() => pendingDelete && deleteMutation.mutate(pendingDelete.id)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={renaming !== null} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent onCloseAutoFocus={returnFocus}>
          <form onSubmit={submitRename} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Rename manual</DialogTitle>
              <DialogDescription>
                Only the title shown here changes, not the file.
              </DialogDescription>
            </DialogHeader>
            <Input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              maxLength={200}
              aria-label="Manual title"
              className="min-h-11"
            />
            <DialogFooter>
              <Button
                type="submit"
                className="min-h-11"
                disabled={renameMutation.isPending || renameValue.trim() === ""}
              >
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {bookletOpen && (
        <Suspense fallback={null}>
          <BookletViewer
            open
            onOpenChange={(open) => !open && setBookletOpen(false)}
            gameId={gameId}
            title={gameTitle}
            onCloseAutoFocus={returnFocus}
          />
        </Suspense>
      )}
      {searchOpen && (
        <Suspense fallback={null}>
          <ManualSearchDialog
            gameId={gameId}
            open
            onOpenChange={setSearchOpen}
            onCloseAutoFocus={returnFocus}
          />
        </Suspense>
      )}
      {openManual && (
        <Suspense fallback={null}>
          <ManualViewer
            open
            onOpenChange={(open) => !open && setOpenManual(null)}
            title={openManual.title}
            url={openManual.url}
            onCloseAutoFocus={returnFocus}
          />
        </Suspense>
      )}
    </section>
  );
}

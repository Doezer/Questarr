import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/queryClient";
import { resolveTargetPlatform } from "@shared/title-utils";

export interface ManualGamePlatform {
  id: number;
  name: string;
}

interface ManualGameFormProps {
  initialTitle: string;
  /** Platforms to offer. Empty (IGDB not configured) hides the field. */
  platforms: ManualGamePlatform[];
  onBack: () => void;
  onAdded: () => void;
  compact?: boolean;
}

class DuplicateGameError extends Error {}

/**
 * Adds a game that IGDB doesn't have: no IGDB id, saved with source "manual", so release search,
 * auto-search, the wishlist and the calendar work from the typed title.
 */
export default function ManualGameForm({
  initialTitle,
  platforms,
  onBack,
  onAdded,
  compact = false,
}: ManualGameFormProps) {
  const [title, setTitle] = useState(initialTitle);
  const [platformId, setPlatformId] = useState("none");
  const [releaseDate, setReleaseDate] = useState("");
  const [duplicateTitle, setDuplicateTitle] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const errorId = `${baseId}-duplicate`;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const heightClass = compact ? "h-11" : "";

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const supportedPlatforms = platforms.filter(({ id, name }) => resolveTargetPlatform(id, name));
  const trimmedTitle = title.trim();

  const addMutation = useMutation({
    mutationFn: async () => {
      const platform = supportedPlatforms.find(({ id }) => String(id) === platformId);
      const response = await apiFetch("/api/games", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmedTitle,
          source: "manual",
          releaseDate: releaseDate || null,
          platforms: platform ? [platform.name] : [],
          targetPlatformId: platform?.id ?? null,
          targetPlatformName: platform?.name ?? null,
        }),
      });
      if (response.status === 409) throw new DuplicateGameError(trimmedTitle);
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Failed to add game");
      }
      return response.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      toast({ description: "Game added to collection successfully" });
    },
    onError: (error: Error) => {
      if (error instanceof DuplicateGameError) {
        // Ignore a late 409 for a title the user has since edited.
        if (error.message === titleRef.current?.value.trim()) setDuplicateTitle(error.message);
        return;
      }
      toast({ description: error.message, variant: "destructive" });
    },
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmedTitle || addMutation.isPending) return;
    setDuplicateTitle(null);
    // Per-call callback: it only runs while this form is still mounted, so a slow response
    // cannot close a form the user reopened in the meantime.
    addMutation.mutate(undefined, { onSuccess: onAdded });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={compact ? "flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4" : "space-y-4"}
      data-testid="form-manual-game"
    >
      <div>
        <h3 className="font-semibold">Add game manually</h3>
        <p className="text-sm text-muted-foreground">
          Not in IGDB? Enter the details yourself. Cover art isn&apos;t available for manual games.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${baseId}-title`}>Title</Label>
        <Input
          id={`${baseId}-title`}
          ref={titleRef}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setDuplicateTitle(null);
          }}
          maxLength={500}
          required
          aria-required="true"
          aria-invalid={duplicateTitle ? true : undefined}
          aria-describedby={duplicateTitle ? errorId : undefined}
          className={heightClass}
          data-testid="input-manual-title"
        />
        {duplicateTitle && (
          <p
            id={errorId}
            role="alert"
            className="flex items-center gap-2 text-sm text-amber-600 in-[.dark]:text-amber-400"
            data-testid="text-manual-duplicate"
          >
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            &quot;{duplicateTitle}&quot; is already in your library.
          </p>
        )}
      </div>

      {supportedPlatforms.length > 0 && (
        <div className="space-y-2">
          <Label htmlFor={`${baseId}-platform`}>Platform (optional)</Label>
          <Select value={platformId} onValueChange={setPlatformId}>
            <SelectTrigger id={`${baseId}-platform`} className={heightClass}>
              <SelectValue placeholder="Not specified" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Not specified</SelectItem>
              {supportedPlatforms.map((platform) => (
                <SelectItem key={platform.id} value={String(platform.id)}>
                  {platform.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor={`${baseId}-date`}>Release date (optional)</Label>
        <Input
          id={`${baseId}-date`}
          type="date"
          value={releaseDate}
          onChange={(e) => setReleaseDate(e.target.value)}
          className={heightClass}
          data-testid="input-manual-release-date"
        />
      </div>

      <div
        className={
          compact
            ? "sticky bottom-0 -mx-4 mt-auto flex justify-between border-t bg-background px-4 py-3"
            : "flex justify-between"
        }
      >
        <Button type="button" variant="ghost" className={heightClass} onClick={onBack}>
          Back
        </Button>
        <Button
          type="submit"
          className={heightClass}
          disabled={!trimmedTitle || addMutation.isPending}
          data-testid="button-manual-add"
        >
          {addMutation.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Plus className="mr-1 h-4 w-4" />
          )}
          {addMutation.isPending ? "Adding..." : "Add game"}
        </Button>
      </div>
    </form>
  );
}

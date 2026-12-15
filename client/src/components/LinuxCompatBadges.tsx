import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { getLinuxBadges, type LinuxBadgeTone } from "@shared/linux-support";
import type { Game } from "@shared/schema";

const TONE_CLASSES: Record<LinuxBadgeTone, string> = {
  good: "border-emerald-500 text-emerald-400",
  ok: "border-amber-500 text-amber-400",
  bad: "border-red-500 text-red-400",
  neutral: "border-border text-muted-foreground",
};

/**
 * Linux compatibility of a game: native support from IGDB, ProtonDB tier and Steam Deck status.
 * Games with a Steam app id also get a button that re-checks ProtonDB and Steam right away.
 */
export default function LinuxCompatBadges({ game }: Readonly<{ game: Game }>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const badges = getLinuxBadges(game);

  const refresh = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/games/${game.id}/linux-compat/refresh`);
      return (await res.json()) as Game;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      toast({ title: "Linux compatibility updated" });
    },
    onError: () =>
      toast({
        title: "Could not check compatibility",
        description: "ProtonDB or Steam could not be reached.",
        variant: "destructive",
      }),
  });

  if (badges.length === 0 && game.steamAppId == null) return null;

  return (
    <>
      {badges.map((badge) => (
        <Badge
          key={badge.id}
          variant="outline"
          className={cn("text-xs", TONE_CLASSES[badge.tone])}
          data-testid={`badge-linux-${badge.id}-${game.id}`}
        >
          {badge.label}
        </Badge>
      ))}
      {game.steamAppId != null && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          aria-label="Check Linux compatibility on ProtonDB and Steam"
          title={
            game.linuxCompatCheckedAt
              ? "Re-check ProtonDB and Steam Deck compatibility"
              : "Check ProtonDB and Steam Deck compatibility"
          }
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          <RefreshCw className={cn("h-3 w-3", refresh.isPending && "motion-safe:animate-spin")} />
        </Button>
      )}
    </>
  );
}

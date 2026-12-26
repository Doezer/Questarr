import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface OwnershipSyncResult {
  reported: number;
  matched: number;
  marked: number;
}

/** "Mark library games as owned" for a library integration (`/api/settings/<path>/sync-owned`). */
export function useOwnershipSync(
  name: string,
  path: string,
  fail: (title: string) => (error: unknown) => Promise<unknown>
) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/settings/${path}/sync-owned`);
      return (await response.json()) as OwnershipSyncResult;
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      toast({
        title: result.marked > 0 ? `${result.marked} game(s) marked as owned` : "Nothing to mark",
        description: `${name} lists ${result.reported} game(s) with an IGDB id; ${result.matched} are in your library.`,
      });
    },
    onError: fail(`${name} ownership sync failed`),
  });
}

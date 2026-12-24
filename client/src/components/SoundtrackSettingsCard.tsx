import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Music } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { SOUNDTRACK_SETTINGS_KEY, type SoundtrackSettings } from "@/lib/soundtrack-settings";

export function SoundtrackSettingsCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<SoundtrackSettings>({
    queryKey: SOUNDTRACK_SETTINGS_KEY,
    queryFn: async () => (await apiRequest("GET", "/api/settings/soundtrack")).json(),
  });
  const save = useMutation({
    mutationFn: async (change: Partial<SoundtrackSettings>) =>
      (await (
        await apiRequest("PUT", "/api/settings/soundtrack", change)
      ).json()) as SoundtrackSettings,
    onSuccess: async (saved) => {
      // A read still in flight would put the old value back over the saved one.
      await queryClient.cancelQueries({ queryKey: SOUNDTRACK_SETTINGS_KEY });
      queryClient.setQueryData(SOUNDTRACK_SETTINGS_KEY, saved);
    },
    onError: (error) =>
      toast({
        title: "Could not save the soundtrack settings",
        description: apiErrorMessage(error),
        variant: "destructive",
      }),
  });

  return (
    <Card id="soundtrack-settings">
      <CardHeader>
        <div className="flex items-center space-x-3">
          <Music className="h-5 w-5 text-muted-foreground" />
          <CardTitle as="h2" className="text-lg">
            Soundtracks
          </CardTitle>
        </div>
        <CardDescription>Play your games&apos; music while you use Questarr.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="soundtrack-enabled">Enable soundtrack features</Label>
          <Switch
            id="soundtrack-enabled"
            checked={data?.enabled ?? false}
            disabled={!data || save.isPending}
            onCheckedChange={(enabled) => save.mutate({ enabled })}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="soundtrack-hover">
            Preview a game&apos;s music when the mouse rests on its cover
          </Label>
          <Switch
            id="soundtrack-hover"
            checked={data?.hoverPreview ?? false}
            disabled={!data?.enabled || save.isPending}
            onCheckedChange={(hoverPreview) => save.mutate({ hoverPreview })}
          />
        </div>
      </CardContent>
    </Card>
  );
}

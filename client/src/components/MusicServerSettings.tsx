import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Music } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface MusicServerForm {
  provider: "subsonic" | "jellyfin";
  url: string;
  username: string;
  secret: string;
}

const EMPTY: MusicServerForm = { provider: "subsonic", url: "", username: "", secret: "" };

/** Connects a Navidrome/Subsonic or Jellyfin server for soundtracks that are not on disk. */
export function MusicServerSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isError, refetch } = useQuery<MusicServerForm>({
    queryKey: ["/api/settings/music-server"],
  });
  const [form, setForm] = useState<MusicServerForm>(EMPTY);

  useEffect(() => {
    if (data) setForm({ ...EMPTY, ...data });
  }, [data]);

  const set = <K extends keyof MusicServerForm>(key: K, value: MusicServerForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const fail = (title: string) => (error: unknown) =>
    toast({ title, description: apiErrorMessage(error), variant: "destructive" });

  const save = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/music-server", form);
    },
    onSuccess: async () => {
      // Game pages may hold tracks from the previous server.
      queryClient.removeQueries({ queryKey: ["music"] });
      toast({ title: "Music server settings saved" });
      // Awaited so the fields stay locked until the saved values are back.
      await queryClient.invalidateQueries({ queryKey: ["/api/settings/music-server"] });
    },
    onError: fail("Could not save the music server settings"),
  });

  const test = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/music-server/test", form);
    },
    onSuccess: () => toast({ title: "Music server reachable" }),
    onError: fail("Music server connection failed"),
  });

  const jellyfin = form.provider === "jellyfin";

  return (
    <Card id="music-server-config">
      <CardHeader>
        <div className="flex items-center space-x-3">
          <Music className="h-5 w-5 text-muted-foreground" />
          <CardTitle as="h2" className="text-lg">
            Music server
          </CardTitle>
        </div>
        <CardDescription>
          Play a game&apos;s soundtrack from Navidrome (or another Subsonic server) or Jellyfin when
          the game folder has none. Audio goes through Questarr, so your browser never connects to
          the music server directly.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isError && !data && (
          <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <span>Could not read the saved settings.</span>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}
        {/* Locked until the saved values are known, so a save cannot wipe them. */}
        <fieldset disabled={!data || save.isPending} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="music-provider">Server type</Label>
            <Select
              value={form.provider}
              onValueChange={(value) => set("provider", value as MusicServerForm["provider"])}
            >
              <SelectTrigger id="music-provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="subsonic">Navidrome / Subsonic</SelectItem>
                <SelectItem value="jellyfin">Jellyfin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="music-url">Server URL</Label>
            <Input
              id="music-url"
              type="url"
              placeholder={jellyfin ? "http://jellyfin:8096" : "http://navidrome:4533"}
              value={form.url}
              onChange={(e) => set("url", e.target.value)}
            />
            {/^http:\/\//i.test(form.url) && (
              <p className="text-xs text-muted-foreground">
                Over plain HTTP, credentials can be read on the network. Use HTTPS outside your LAN.
              </p>
            )}
          </div>
          {!jellyfin && (
            <div className="space-y-2">
              <Label htmlFor="music-username">Username</Label>
              <Input
                id="music-username"
                autoComplete="off"
                value={form.username}
                onChange={(e) => set("username", e.target.value)}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="music-secret">{jellyfin ? "API key" : "Password"}</Label>
            <Input
              id="music-secret"
              type="password"
              autoComplete="new-password"
              value={form.secret}
              onChange={(e) => set("secret", e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Leave the URL empty and save to disconnect.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => test.mutate()}
              disabled={test.isPending || !form.url}
            >
              {test.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Test
            </Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              {save.isPending ? "Saving..." : "Save"}
            </Button>
          </div>
        </fieldset>
      </CardContent>
    </Card>
  );
}

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Music } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { withBasePath } from "@/lib/app-path";
import { useSpotifyPlayer } from "@/lib/spotify-player";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** The address Spotify sends the user back to after they allow their app. */
export function spotifyRedirectUri(): string {
  return window.location.origin + withBasePath("/spotify-callback");
}

const usableForSpotify = () =>
  window.location.protocol === "https:" ||
  ["127.0.0.1", "[::1]"].includes(window.location.hostname);

export function SpotifySettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const player = useSpotifyPlayer();
  const { data, isPending, refetch } = useQuery<{ connected: boolean; clientId: string }>({
    queryKey: ["/api/spotify"],
  });
  const [clientId, setClientId] = useState("");
  const fail = (title: string) => (error: unknown) =>
    toast({ title, description: apiErrorMessage(error), variant: "destructive" });

  const connect = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/spotify/login", {
        clientId: clientId.trim(),
        redirectUri: spotifyRedirectUri(),
      });
      window.location.assign(((await res.json()) as { url: string }).url);
    },
    onError: fail("Could not start the Spotify sign-in"),
  });

  const disconnect = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/spotify");
    },
    onSuccess: async () => {
      player.close();
      queryClient.removeQueries({ queryKey: ["music"] });
      toast({ title: "Spotify disconnected" });
      // Kept if the refetch fails, so the card does not go on saying "connected".
      queryClient.setQueryData(["/api/spotify"], { connected: false, clientId: "" });
      await queryClient.invalidateQueries({ queryKey: ["/api/spotify"] });
    },
    onError: fail("Could not disconnect Spotify"),
  });

  return (
    <Card id="spotify-config">
      <CardHeader>
        <div className="flex items-center space-x-3">
          <Music className="h-5 w-5 text-muted-foreground" />
          <CardTitle as="h2" className="text-lg">
            Spotify
          </CardTitle>
        </div>
        <CardDescription>
          Play a game&apos;s soundtrack from Spotify when you have no other copy.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            You need <strong>Spotify Premium</strong>.
          </li>
          <li>
            You need <strong>your own Spotify developer app</strong>. Spotify limits such an app to{" "}
            <strong>five users</strong>, whom you list in its dashboard.
          </li>
          <li>Questarr must be opened over HTTPS, or on 127.0.0.1.</li>
        </ul>
        {!data ? (
          isPending ? (
            <p className="text-sm text-muted-foreground">Checking the connection…</p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-destructive">Could not check the Spotify connection.</p>
              <Button variant="outline" onClick={() => refetch()}>
                Retry
              </Button>
            </div>
          )
        ) : data.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">Connected with client ID {data.clientId}.</p>
            <Button
              variant="outline"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </Button>
          </div>
        ) : (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              <li>
                Create an app on the{" "}
                <a
                  href="https://developer.spotify.com/dashboard"
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline"
                >
                  Spotify developer dashboard
                </a>{" "}
                and tick Web API and Web Playback SDK.
              </li>
              <li>
                Add this redirect URI: <code className="break-all">{spotifyRedirectUri()}</code>
              </li>
              <li>Paste the app&apos;s client ID below. No client secret is needed.</li>
            </ol>
            {!usableForSpotify() && (
              <p role="alert" className="text-sm text-destructive">
                Spotify refuses this address. Open Questarr over HTTPS to connect.
              </p>
            )}
            <div className="space-y-2">
              <Label htmlFor="spotify-client-id">Client ID</Label>
              <Input
                id="spotify-client-id"
                autoComplete="off"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button
                onClick={() => connect.mutate()}
                disabled={connect.isPending || !clientId.trim() || !usableForSpotify()}
              >
                Connect Spotify
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import GameSoundtrack from "./GameSoundtrack";
import type { SoundtrackTrack } from "@/lib/soundtrack-player";

export interface MusicAlbum {
  id: string;
  name: string;
  artist: string;
  trackCount: number | null;
}

export interface ServerSoundtrackData {
  configured: boolean;
  server?: string | undefined;
  album: MusicAlbum | null;
  tracks: SoundtrackTrack[];
  /** The remembered album could not be loaded and no other one matched. */
  lookupFailed?: boolean | undefined;
}

interface ServerSoundtrackProps {
  readonly gameId: string;
  readonly gameTitle: string;
  readonly coverUrl?: string | null | undefined;
  readonly data: ServerSoundtrackData;
}

/** A game's soundtrack as found on the music server, with a way to pick another album. */
export default function ServerSoundtrack({
  gameId,
  gameTitle,
  coverUrl,
  data,
}: ServerSoundtrackProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState(gameTitle);
  const [submitted, setSubmitted] = useState(gameTitle);

  const search = useQuery<{ server: string; albums: MusicAlbum[] }>({
    queryKey: ["music", gameId, "albums", submitted],
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        `/api/games/${gameId}/music/albums?q=${encodeURIComponent(submitted)}`
      );
      return res.json();
    },
    enabled: picking,
  });

  const choose = useMutation({
    mutationFn: async (album: MusicAlbum) => {
      await apiRequest("PUT", `/api/games/${gameId}/music/album`, {
        album,
        server: search.data?.server,
      });
    },
    onSuccess: () => {
      setPicking(false);
      queryClient.invalidateQueries({ queryKey: ["music", gameId] });
    },
    onError: (error) => {
      // The server may have been changed elsewhere: fetch what belongs to the current one.
      queryClient.invalidateQueries({ queryKey: ["music", gameId] });
      toast({
        title: "Could not use this album",
        description: apiErrorMessage(error),
        variant: "destructive",
      });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(query.trim() || gameTitle);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {data.lookupFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">
              Could not load the album chosen from your music server.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                queryClient.invalidateQueries({ queryKey: ["music", gameId], exact: true })
              }
            >
              Retry
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {data.album
              ? `From your music server: ${data.album.name}`
              : "No album on your music server matches this title."}
          </p>
        )}
        <Button variant="outline" size="sm" onClick={() => setPicking((open) => !open)}>
          {picking ? "Cancel" : data.album ? "Change album" : "Choose album"}
        </Button>
      </div>

      {picking && (
        <div className="space-y-2 rounded-md border border-border p-2">
          <form onSubmit={submit} className="flex gap-2">
            <Input
              aria-label="Search albums"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
          {search.isFetching ? (
            <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label="Searching" />
          ) : search.error ? (
            <p className="text-sm text-destructive">{apiErrorMessage(search.error)}</p>
          ) : search.data && search.data.albums.length === 0 ? (
            <p className="text-sm text-muted-foreground">No album found.</p>
          ) : (
            <ul className="max-h-60 overflow-y-auto">
              {search.data?.albums.map((album) => (
                <li key={album.id}>
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start whitespace-normal py-2 text-left"
                    disabled={choose.isPending}
                    onClick={() => choose.mutate(album)}
                  >
                    <span>
                      {album.name}
                      <span className="block text-xs text-muted-foreground">
                        {[album.artist, album.trackCount ? `${album.trackCount} tracks` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {data.tracks.length > 0 && (
        <GameSoundtrack
          gameId={gameId}
          gameTitle={gameTitle}
          coverUrl={coverUrl}
          tracks={data.tracks}
          source="server"
          server={data.server}
        />
      )}
    </div>
  );
}

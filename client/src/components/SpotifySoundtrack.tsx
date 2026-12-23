import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pause, Play } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useSpotifyPlayer } from "@/lib/spotify-player";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface SpotifyAlbum {
  id: string;
  name: string;
  artist: string;
  trackCount: number | null;
  image: string | null;
}

export interface SpotifySoundtrackData {
  connected: boolean;
  album: SpotifyAlbum | null;
  tracks: { id: string; title: string; artist: string; disc: number; durationMs: number }[];
}

interface SpotifySoundtrackProps {
  readonly gameId: string;
  readonly gameTitle: string;
  readonly data: SpotifySoundtrackData;
}

const duration = (ms: number) => {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** A game's soundtrack as found on Spotify, with a way to pick another album. */
export default function SpotifySoundtrack({ gameId, gameTitle, data }: SpotifySoundtrackProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const player = useSpotifyPlayer();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState(`${gameTitle} soundtrack`);
  const [submitted, setSubmitted] = useState("");

  const search = useQuery<{ albums: SpotifyAlbum[] }>({
    queryKey: ["music", gameId, "spotify-albums", submitted],
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        `/api/games/${gameId}/spotify/albums?q=${encodeURIComponent(submitted)}`
      );
      return res.json();
    },
    enabled: picking,
    retry: false,
  });

  const choose = useMutation({
    mutationFn: async (album: SpotifyAlbum) => {
      await apiRequest("PUT", `/api/games/${gameId}/spotify/album`, { album });
    },
    onSuccess: () => {
      setPicking(false);
      queryClient.invalidateQueries({ queryKey: ["music", gameId, "spotify"] });
    },
    onError: (error) =>
      toast({
        title: "Could not use this album",
        description: apiErrorMessage(error),
        variant: "destructive",
      }),
  });

  const { prepare } = player;
  const playable = data.tracks.length > 0;
  useEffect(() => {
    if (playable) prepare();
  }, [playable, prepare]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(query.trim());
  };

  const { album, tracks } = data;
  const ids = tracks.map((t) => t.id);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {album ? (
          <div className="flex min-w-0 items-center gap-3">
            {album.image && <img src={album.image} alt="" className="h-12 w-12 rounded" />}
            <div className="min-w-0 text-sm">
              <p className="truncate">{album.name}</p>
              <p className="truncate text-xs text-muted-foreground">{album.artist}</p>
              <a
                href={`https://open.spotify.com/album/${album.id}`}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-primary underline"
              >
                From Spotify
              </a>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No Spotify album matches this title.</p>
        )}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setPicking((open) => !open)}>
            {picking ? "Cancel" : "Choose Spotify album"}
          </Button>
          {tracks.length > 0 && (
            <Button size="sm" disabled={!player.ready} onClick={() => player.play(ids)}>
              <Play className="mr-1 h-4 w-4" />
              Play on Spotify
            </Button>
          )}
        </div>
      </div>

      {picking && (
        <div className="space-y-2 rounded-md border border-border p-2">
          <form onSubmit={submit} className="flex gap-2">
            <Input
              aria-label="Search Spotify albums"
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
              {search.data?.albums.map((found) => (
                <li key={found.id} className="flex items-center gap-2">
                  {found.image && <img src={found.image} alt="" className="h-10 w-10 rounded" />}
                  <Button
                    variant="ghost"
                    className="h-auto flex-1 justify-start whitespace-normal py-2 text-left"
                    disabled={choose.isPending}
                    onClick={() => choose.mutate(found)}
                  >
                    <span>
                      {found.name}
                      <span className="block text-xs text-muted-foreground">
                        {[found.artist, found.trackCount ? `${found.trackCount} tracks` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </Button>
                  <a
                    href={`https://open.spotify.com/album/${found.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 text-xs text-primary underline"
                  >
                    Spotify
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tracks.length > 0 && (
        <ol className="divide-y divide-border rounded-md border border-border">
          {tracks.map((track, i) => {
            const isCurrent = player.current?.trackId === track.id;
            return (
              <li key={track.id} className="flex items-center gap-2 px-2 py-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 shrink-0"
                  aria-label={`${isCurrent && player.playing ? "Pause" : "Play"} ${track.title}`}
                  disabled={!isCurrent && !player.ready}
                  onClick={() => (isCurrent ? player.toggle() : player.play(ids, i))}
                >
                  {isCurrent && player.playing ? (
                    <Pause className="h-4 w-4" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                </Button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{track.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{track.artist}</p>
                </div>
                <span className="text-xs text-muted-foreground">{duration(track.durationMs)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useOptionalSoundtrackPlayer } from "@/lib/soundtrack-player";
import { useSpotifyPlayer } from "@/lib/spotify-player";
import { youTubeEmbedUrl, type YouTubeLink } from "@shared/youtube";

interface YouTubeSoundtrackProps {
  readonly gameId: string;
  readonly gameTitle: string;
}

const youTubeSearchUrl = (gameTitle: string) =>
  "https://www.youtube.com/results?search_query=" +
  encodeURIComponent(gameTitle + " original soundtrack");

/** A YouTube video or playlist the user picked, for a game with no soundtrack on file. */
export default function YouTubeSoundtrack({ gameId, gameTitle }: YouTubeSoundtrackProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const local = useOptionalSoundtrackPlayer();
  const spotify = useSpotifyPlayer();
  const [url, setUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const queryKey = ["youtube", gameId];

  const { data, isError, refetch } = useQuery<{ link: YouTubeLink | null }>({
    queryKey,
    queryFn: async () => (await apiRequest("GET", `/api/games/${gameId}/youtube`)).json(),
    retry: false,
  });

  const save = useMutation({
    mutationFn: async (next: string | null) => {
      const res = next
        ? await apiRequest("PUT", `/api/games/${gameId}/youtube`, { url: next })
        : await apiRequest("DELETE", `/api/games/${gameId}/youtube`);
      return (await res.json()) as { link: YouTubeLink | null };
    },
    onSuccess: (saved) => {
      setUrl("");
      setPlaying(false);
      queryClient.setQueryData(queryKey, saved);
    },
    onError: (error, next) =>
      toast({
        title: next ? "Could not save the link" : "Could not remove the link",
        description: apiErrorMessage(error),
        variant: "destructive",
      }),
  });

  // Resuming another player unloads the video. Only a new start counts: play() below pauses them,
  // and they still read as playing for a moment.
  const otherPlaying = !!local?.playing || spotify.playing;
  const otherWasPlaying = useRef(otherPlaying);
  useEffect(() => {
    if (otherPlaying && !otherWasPlaying.current) setPlaying(false);
    otherWasPlaying.current = otherPlaying;
  }, [otherPlaying]);

  const play = () => {
    // Two soundtracks at once would be noise.
    if (local?.playing) local.toggle();
    if (spotify.playing) spotify.toggle();
    setPlaying(true);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim()) save.mutate(url.trim());
  };

  if (isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Could not load your YouTube link.</p>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!data) return null;

  if (data.link) {
    return (
      <div className="max-w-xl space-y-2">
        {/* YouTube requires a visible player of at least 200 by 200 pixels. */}
        <div className="aspect-video min-h-[202px] overflow-hidden rounded-xl border border-card-border bg-black">
          {playing ? (
            <iframe
              className="h-full w-full"
              src={youTubeEmbedUrl(data.link)}
              title={`${gameTitle} soundtrack on YouTube`}
              allow="autoplay; encrypted-media; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          ) : (
            <button
              type="button"
              onClick={play}
              className="flex h-full w-full items-center justify-center gap-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <Play className="h-6 w-6 fill-current" />
              Play from YouTube
            </button>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={save.isPending}
          onClick={() => save.mutate(null)}
        >
          Remove YouTube link
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="max-w-xl space-y-2">
      <label htmlFor={`youtube-${gameId}`} className="text-sm text-muted-foreground">
        No soundtrack on file? Paste a YouTube video or playlist link.
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={`youtube-${gameId}`}
          className="min-w-0 flex-1"
          value={url}
          maxLength={2048}
          placeholder="https://www.youtube.com/playlist?list=…"
          onChange={(event) => setUrl(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={!url.trim() || save.isPending}>
          Save link
        </Button>
      </div>
      <a
        href={youTubeSearchUrl(gameTitle)}
        target="_blank"
        rel="noopener"
        className="inline-block text-xs text-primary underline"
      >
        Search YouTube for it
      </a>
    </form>
  );
}

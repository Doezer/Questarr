import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useSoundtrackPlayer } from "@/lib/soundtrack-player";
import { useToast } from "@/hooks/use-toast";

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";

interface SdkState {
  paused: boolean;
  track_window: {
    current_track: {
      id: string;
      name: string;
      artists: { name: string }[];
      album: { name: string; uri: string; images: { url: string }[] };
    };
  };
}

export interface SdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  pause(): Promise<void>;
  togglePlay(): Promise<void>;
  previousTrack(): Promise<void>;
  nextTrack(): Promise<void>;
  /** Must run inside a click on browsers that block autoplay. */
  activateElement?(): Promise<void>;
  addListener(event: string, callback: (data: never) => void): void;
}

declare global {
  interface Window {
    Spotify?: {
      Player: new (options: {
        name: string;
        getOAuthToken: (callback: (token: string) => void) => void;
      }) => SdkPlayer;
    };
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

let sdk: Promise<void> | null = null;

function loadSdk(): Promise<void> {
  if (window.Spotify) return Promise.resolve();
  sdk ??= new Promise<void>((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.onerror = () => {
      sdk = null;
      script.remove();
      reject(new Error("Could not load Spotify's player"));
    };
    document.body.appendChild(script);
  });
  return sdk;
}

async function fetchToken(): Promise<string> {
  const res = await apiRequest("GET", "/api/spotify/token");
  return ((await res.json()) as { accessToken: string }).accessToken;
}

export interface SpotifyNowPlaying {
  trackId: string;
  title: string;
  artist: string;
  albumId: string;
  image: string | null;
}

interface SpotifyPlayerValue {
  current: SpotifyNowPlaying | null;
  playing: boolean;
  /** Play an album's tracks from `startIndex`. */
  play: (trackIds: string[], startIndex?: number) => Promise<void>;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  close: () => void;
}

/** Outside the provider there is nothing to play on, so every control does nothing. */
const IDLE: SpotifyPlayerValue = {
  current: null,
  playing: false,
  play: async () => {},
  toggle: () => {},
  next: () => {},
  previous: () => {},
  close: () => {},
};

const SpotifyPlayerContext = createContext<SpotifyPlayerValue>(IDLE);

export function SpotifyPlayerProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { toast } = useToast();
  const local = useSoundtrackPlayer();
  const playerRef = useRef<SdkPlayer | null>(null);
  const deviceRef = useRef<Promise<string> | null>(null);
  const [current, setCurrent] = useState<SpotifyNowPlaying | null>(null);
  const [playing, setPlaying] = useState(false);

  const fail = useCallback(
    (description: string) =>
      toast({ title: "Spotify playback failed", description, variant: "destructive" }),
    [toast]
  );

  const close = useCallback(() => {
    playerRef.current?.disconnect();
    playerRef.current = null;
    deviceRef.current = null;
    setCurrent(null);
    setPlaying(false);
  }, []);

  useEffect(() => close, [close]);

  /** Creates the in-browser Spotify device on first use. */
  const device = useCallback((): Promise<string> => {
    deviceRef.current ??= loadSdk().then(
      () =>
        new Promise<string>((resolve, reject) => {
          if (!window.Spotify) return reject(new Error("Could not load Spotify's player"));
          const player = new window.Spotify.Player({
            name: "Questarr",
            getOAuthToken: (callback) => {
              fetchToken().then(callback, (error) => fail(apiErrorMessage(error)));
            },
          });
          playerRef.current = player;
          player.addListener("ready", ({ device_id }: { device_id: string }) => resolve(device_id));
          player.addListener("player_state_changed", (state: SdkState | null) => {
            if (!state || playerRef.current !== player) return;
            const track = state.track_window.current_track;
            setPlaying(!state.paused);
            setCurrent({
              trackId: track.id,
              title: track.name,
              artist: track.artists.map((a) => a.name).join(", "),
              albumId: track.album.uri.split(":").pop() ?? "",
              image: track.album.images[0]?.url ?? null,
            });
          });
          const refuse = ({ message }: { message: string }) => reject(new Error(message));
          player.addListener("initialization_error", refuse);
          player.addListener("authentication_error", refuse);
          player.addListener("account_error", () =>
            reject(new Error("Playback needs Spotify Premium"))
          );
          player.connect().then((ok) => {
            if (!ok) reject(new Error("Could not connect to Spotify"));
          }, reject);
        })
    );
    return deviceRef.current;
  }, [fail]);

  const closeLocal = local.close;
  const play = useCallback(
    async (trackIds: string[], startIndex = 0) => {
      // Spotify's terms forbid overlapping its audio with anything else.
      closeLocal();
      try {
        const pendingDevice = device();
        void playerRef.current?.activateElement?.();
        const id = await pendingDevice;
        const token = await fetchToken();
        const res = await fetch(
          `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(id)}`,
          {
            method: "PUT",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              uris: trackIds.map((trackId) => `spotify:track:${trackId}`),
              offset: { position: startIndex },
            }),
          }
        );
        if (!res.ok) throw new Error(`Spotify answered ${res.status}`);
      } catch (error) {
        close();
        fail(apiErrorMessage(error));
      }
    },
    [closeLocal, device, close, fail]
  );

  // The other way round: local or music-server audio starting stops Spotify.
  const localPlaying = local.playing;
  useEffect(() => {
    if (localPlaying) close();
  }, [localPlaying, close]);

  const toggle = useCallback(() => void playerRef.current?.togglePlay(), []);
  const next = useCallback(() => void playerRef.current?.nextTrack(), []);
  const previous = useCallback(() => void playerRef.current?.previousTrack(), []);

  const value = useMemo(
    () => ({ current, playing, play, toggle, next, previous, close }),
    [current, playing, play, toggle, next, previous, close]
  );

  return <SpotifyPlayerContext.Provider value={value}>{children}</SpotifyPlayerContext.Provider>;
}

export function useSpotifyPlayer(): SpotifyPlayerValue {
  return useContext(SpotifyPlayerContext);
}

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
import { setAudioBusy } from "@/lib/hover-preview";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useSoundtrackPlayer } from "@/lib/soundtrack-player";
import { useToast } from "@/hooks/use-toast";

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
/** How long Spotify has to announce the in-browser device. */
const READY_TIMEOUT_MS = 15_000;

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
    const script = document.createElement("script");
    const giveUp = () => {
      // Already given up on: a late error must not drop a newer load.
      if (!script.isConnected) return;
      clearTimeout(timer);
      sdk = null;
      script.remove();
      reject(new Error("Could not load Spotify's player"));
    };
    // A script that loads but never calls back would otherwise be waited for for good.
    const timer = setTimeout(giveUp, READY_TIMEOUT_MS);
    window.onSpotifyWebPlaybackSDKReady = () => {
      clearTimeout(timer);
      // `window.Spotify` answers from here on, so only a load in progress is kept.
      sdk = null;
      resolve();
    };
    script.src = SDK_URL;
    script.onerror = giveUp;
    document.body.appendChild(script);
  });
  return sdk;
}

async function fetchToken(signal?: AbortSignal): Promise<string> {
  const res = await apiRequest("GET", "/api/spotify/token", undefined, signal);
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
  /** Load Spotify's script ahead of a click, so the click can unlock audio. */
  prepare: () => void;
  /** The script has loaded, or failed to: a click can now be acted on within the click itself. */
  ready: boolean;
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
  prepare: () => {},
  ready: true,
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
  /** Bumped by `close`, so work started before it is dropped. */
  const sessionRef = useRef(0);
  const playRef = useRef(0);
  /** Playback requests go out one at a time, so the last click is the one Spotify applies. */
  const sendRef = useRef<Promise<unknown>>(Promise.resolve());
  const abortRef = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<SpotifyNowPlaying | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => setAudioBusy("spotify", playing), [playing]);
  const [ready, setReady] = useState(() => !!window.Spotify);

  const fail = useCallback(
    (description: string) =>
      toast({ title: "Spotify playback failed", description, variant: "destructive" }),
    [toast]
  );

  const close = useCallback(() => {
    sessionRef.current += 1;
    // A request still on its way belongs to the closed player: drop it and the queue behind it.
    abortRef.current?.abort();
    sendRef.current = Promise.resolve();
    playerRef.current?.disconnect();
    playerRef.current = null;
    deviceRef.current = null;
    setCurrent(null);
    setPlaying(false);
  }, []);

  useEffect(() => close, [close]);

  // Keep the page's bottom padding in step with the dock, as the soundtrack player does.
  useEffect(() => {
    document.documentElement.style.setProperty("--spotify-dock-h", current ? "5rem" : "0px");
  }, [current]);

  /** Creates the in-browser Spotify device on first use. */
  const device = useCallback((): Promise<string> => {
    if (deviceRef.current) return deviceRef.current;
    const session = sessionRef.current;
    const create = () =>
      new Promise<string>((resolve, reject) => {
        if (!window.Spotify || session !== sessionRef.current) {
          return reject(new Error("Could not load Spotify's player"));
        }
        let ready = false;
        const timer = setTimeout(
          () => reject(new Error("Spotify's player did not answer")),
          READY_TIMEOUT_MS
        );
        const refuse = (message: string) => {
          clearTimeout(timer);
          reject(new Error(message));
        };
        const player = new window.Spotify.Player({
          name: "Questarr",
          getOAuthToken: (callback) => {
            fetchToken().then(callback, (error) => {
              const message = apiErrorMessage(error);
              refuse(message);
              // Once the device exists nothing is waiting on the promise, so say it here.
              if (ready && playerRef.current === player) fail(message);
            });
          },
        });
        playerRef.current = player;
        player.addListener("ready", ({ device_id }: { device_id: string }) => {
          clearTimeout(timer);
          ready = true;
          resolve(device_id);
        });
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
        const onError = ({ message }: { message: string }) => {
          refuse(message);
          // Once the device exists nothing is waiting on the promise, so say it here.
          if (ready && playerRef.current === player) fail(message);
        };
        player.addListener("initialization_error", onError);
        player.addListener("authentication_error", onError);
        player.addListener("account_error", () =>
          onError({ message: "Playback needs Spotify Premium" })
        );
        player.connect().then(
          (ok) => {
            if (!ok) refuse("Could not connect to Spotify");
          },
          () => refuse("Could not connect to Spotify")
        );
      });
    // `play` only gets here with the script loaded, so the player exists inside the click.
    const pending = create();
    deviceRef.current = pending;
    // A device that failed is not kept, whether or not a play is still waiting for it.
    pending.catch(() => {
      if (deviceRef.current !== pending) return;
      deviceRef.current = null;
      playerRef.current?.disconnect();
      playerRef.current = null;
    });
    return pending;
  }, [fail]);

  const prepare = useCallback(() => {
    // Ready on failure too: the play that needs the script then reports it.
    const done = () => setReady(true);
    loadSdk().then(done, done);
  }, []);

  const closeLocal = local.close;
  const play = useCallback(
    async (trackIds: string[], startIndex = 0) => {
      // Spotify's terms forbid overlapping its audio with anything else.
      closeLocal();
      const session = sessionRef.current;
      const request = ++playRef.current;
      // The load ahead of the click failed. A player made after loading it now would be outside
      // this click and could stay silent, so load, then ask for another one.
      // Closed, or overtaken by a newer click: leave the player alone.
      const stale = () => session !== sessionRef.current || request !== playRef.current;
      if (!window.Spotify) {
        try {
          await loadSdk();
          if (stale()) return;
          toast({ title: "Spotify's player is ready", description: "Press play again." });
        } catch (error) {
          if (stale()) return;
          fail(apiErrorMessage(error));
        }
        return;
      }
      try {
        const pendingDevice = device();
        void playerRef.current?.activateElement?.();
        const id = await pendingDevice;
        if (stale()) return;
        const send = sendRef.current.then(async () => {
          if (stale()) return null;
          const controller = new AbortController();
          abortRef.current = controller;
          // A token or playback request that never answers must not hold up every later click.
          const timer = setTimeout(() => controller.abort(), READY_TIMEOUT_MS);
          try {
            // Fetched in turn, so a wait behind another request cannot leave it out of date.
            const token = await fetchToken(controller.signal);
            if (stale()) return null;
            return await fetch(
              `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(id)}`,
              {
                method: "PUT",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                  uris: trackIds.map((trackId) => `spotify:track:${trackId}`),
                  offset: { position: startIndex },
                }),
                signal: controller.signal,
              }
            );
          } catch (error) {
            if (controller.signal.aborted)
              throw new Error("Spotify did not answer", { cause: error });
            throw error;
          } finally {
            clearTimeout(timer);
          }
        });
        sendRef.current = send.catch(() => undefined);
        const res = await send;
        if (!res || stale()) return;
        if (!res.ok) throw new Error(`Spotify answered ${res.status}`);
      } catch (error) {
        if (stale()) return;
        close();
        fail(apiErrorMessage(error));
      }
    },
    [closeLocal, device, close, fail, toast]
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
    () => ({ current, playing, prepare, ready, play, toggle, next, previous, close }),
    [current, playing, prepare, ready, play, toggle, next, previous, close]
  );

  return <SpotifyPlayerContext.Provider value={value}>{children}</SpotifyPlayerContext.Provider>;
}

export function useSpotifyPlayer(): SpotifyPlayerValue {
  return useContext(SpotifyPlayerContext);
}

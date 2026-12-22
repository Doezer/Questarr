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
import { withBasePath } from "@/lib/app-path";
import { apiFetch, getBearerToken } from "@/lib/queryClient";

export interface SoundtrackTrack {
  id: string;
  title: string;
  folder: string;
  format: string;
  size: number;
}

export type SoundtrackSource = "local" | "server";

export interface QueueItem {
  /** Where the track is streamed from; the game folder unless stated. */
  source?: SoundtrackSource | undefined;
  /** Which music server the track id belongs to. */
  server?: string | undefined;
  gameId: string;
  gameTitle: string;
  coverUrl?: string | null | undefined;
  track: SoundtrackTrack;
}

export function soundtrackStreamUrl(
  gameId: string,
  trackId: string,
  source: SoundtrackSource = "local",
  server = ""
): string {
  const base = source === "server" ? "music" : "soundtrack";
  const query = source === "server" ? `?server=${encodeURIComponent(server)}` : "";
  return withBasePath(`/api/games/${gameId}/${base}/tracks/${trackId}/stream${query}`);
}

interface SoundtrackPlayerValue {
  queue: QueueItem[];
  index: number;
  current: QueueItem | null;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  /** Replace the queue and start playing at `startIndex`. */
  playQueue: (items: QueueItem[], startIndex?: number) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (value: number) => void;
  close: () => void;
}

const SoundtrackPlayerContext = createContext<SoundtrackPlayerValue | null>(null);

const VOLUME_KEY = "questarr:soundtrack-volume";

function readStoredVolume(): number {
  try {
    const stored = localStorage.getItem(VOLUME_KEY);
    if (stored === null || stored === "") return 0.8;
    const raw = Number(stored);
    return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.8;
  } catch {
    return 0.8;
  }
}

/** Holds one <audio> element for the whole app, so playback survives page navigation. */
export function SoundtrackPlayerProvider({ children }: Readonly<{ children: ReactNode }>) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(readStoredVolume);
  // Bumped by every playQueue call so choosing the track that is already current restarts it.
  const [playRequest, setPlayRequest] = useState(0);

  const current = queue[index] ?? null;

  const next = useCallback(() => {
    setIndex((i) => (i + 1 < queue.length ? i + 1 : i));
  }, [queue.length]);

  const previous = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    setIndex((i) => Math.max(0, i - 1));
  }, []);

  // Load and play whenever the current track changes.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    setDuration(0);
    const url = soundtrackStreamUrl(
      current.gameId,
      current.track.id,
      current.source,
      current.server
    );
    const start = () => audio.play().catch(() => setPlaying(false));
    if (!getBearerToken()) {
      audio.src = url;
      start();
      return;
    }
    // A migrated bearer-only session has no cookie for the media request to carry, so fetch the
    // file with the Authorization header and play it from memory.
    let objectUrl: string | null = null;
    let cancelled = false;
    const controller = new AbortController();
    // Stop the previous track now, so it cannot end (and advance the queue) while this one loads.
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    setPosition(0);
    setPlaying(false);
    apiFetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        audio.src = objectUrl;
        start();
      })
      .catch(() => {
        if (!cancelled) audio.dispatchEvent(new Event("error"));
      });
    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [current?.gameId, current?.track.id, playRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  // Keep room under the page for the dock, and wire up lock-screen controls.
  useEffect(() => {
    document.documentElement.style.setProperty("--soundtrack-dock-h", current ? "4.5rem" : "0px");
    if (!("mediaSession" in navigator)) return;
    if (!current) {
      // Nothing is playing any more (closed or signed out): drop titles and artwork too.
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: current.track.title,
      artist: current.gameTitle,
      ...(current.coverUrl ? { artwork: [{ src: current.coverUrl }] } : {}),
    });
    navigator.mediaSession.setActionHandler("previoustrack", previous);
    navigator.mediaSession.setActionHandler("nexttrack", next);
    return () => {
      navigator.mediaSession.setActionHandler("previoustrack", null);
      navigator.mediaSession.setActionHandler("nexttrack", null);
    };
  }, [current, next, previous]);

  const playQueue = useCallback((items: QueueItem[], startIndex = 0) => {
    if (items.length === 0) return;
    setQueue(items);
    setIndex(Math.min(Math.max(startIndex, 0), items.length - 1));
    setPlayRequest((n) => n + 1);
  }, []);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => setPlaying(false));
    else audio.pause();
  }, []);

  const seek = useCallback((seconds: number) => {
    if (audioRef.current) audioRef.current.currentTime = seconds;
  }, []);

  const setVolume = useCallback((value: number) => {
    setVolumeState(value);
    try {
      localStorage.setItem(VOLUME_KEY, String(value));
    } catch {
      // Storage unavailable: the volume just won't persist.
    }
  }, []);

  const close = useCallback(() => {
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.removeAttribute("src");
    setQueue([]);
    setIndex(0);
    setPlaying(false);
    setPosition(0);
    setDuration(0);
  }, []);

  const handleEnded = useCallback(() => {
    if (index + 1 < queue.length) setIndex(index + 1);
    else setPlaying(false);
  }, [index, queue.length]);

  const value = useMemo<SoundtrackPlayerValue>(
    () => ({
      queue,
      index,
      current,
      playing,
      position,
      duration,
      volume,
      playQueue,
      toggle,
      next,
      previous,
      seek,
      setVolume,
      close,
    }),
    [
      queue,
      index,
      current,
      playing,
      position,
      duration,
      volume,
      playQueue,
      toggle,
      next,
      previous,
      seek,
      setVolume,
      close,
    ]
  );

  return (
    <SoundtrackPlayerContext.Provider value={value}>
      {children}
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onEnded={handleEnded}
        onError={() => {
          // A broken file should not stall the queue.
          if (index + 1 < queue.length) setIndex(index + 1);
          else setPlaying(false);
        }}
      >
        <track kind="captions" />
      </audio>
    </SoundtrackPlayerContext.Provider>
  );
}

export function useSoundtrackPlayer(): SoundtrackPlayerValue {
  const ctx = useContext(SoundtrackPlayerContext);
  if (!ctx) throw new Error("useSoundtrackPlayer must be used inside SoundtrackPlayerProvider");
  return ctx;
}

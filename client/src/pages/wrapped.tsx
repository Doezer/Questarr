import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
  type TouchEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { toPng } from "html-to-image";
import { Download, Loader2, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import { Link } from "wouter";
import type { Wrapped, WrappedGame } from "@shared/wrapped";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { routePaths } from "@/lib/routes";
import { useAuth } from "@/lib/auth";
import { useViewerZone } from "@/hooks/use-viewer-zone";
import { useToast } from "@/hooks/use-toast";
import { formatMinutes } from "@/lib/play-time";

/** How long each story card stays up before the next one slides in. */
const STORY_MS = 7000;
/** A press longer than this is a hold-to-pause, not a tap. */
const HOLD_MS = 250;
/** The background track was generated with AI; the page says so next to the music button. */
const MUSIC_SRC = "/audio/wrapped-theme.mp3";
const MUSIC_VOLUME = 0.35;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** A click this soon after a swipe is the browser echoing the touch, not a tap. */
const SWIPE_CLICK_MS = 500;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const PLAYER_BLURBS: Record<Wrapped["playerType"], string> = {
  "Daily Grinder": "You played day after day. Consistency is your superpower.",
  Marathoner: "When you sit down to play, you really sit down.",
  Finisher: "You roll the credits. Plenty of games saw their ending this year.",
  "Backlog Collector": "The library keeps growing faster than the play time. No judgement.",
  Explorer: "You hopped between genres and tried a bit of everything.",
  "Steady Player": "A calm, steady year of gaming. Quality over quantity.",
};

/** The year to recap by default: the previous one during January, the current one otherwise. */
export function defaultWrappedYear(now: Date = new Date()): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

interface CardDef {
  id: string;
  label: string;
  gradient: string;
  /** A cover from the recap used as the blurred slide background, when one is available. */
  cover?: string | null;
  body: ReactNode;
}

function Big({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="text-5xl font-extrabold tracking-tight tabular-nums">{children}</p>;
}

function Eyebrow({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p className="text-xs font-semibold uppercase tracking-widest text-white/70">{children}</p>
  );
}

function GameRow({ game, rank }: Readonly<{ game: WrappedGame; rank: number }>) {
  return (
    <li className="flex items-center gap-3">
      <span className="w-5 text-lg font-bold tabular-nums text-white/70">{rank}</span>
      {game.coverUrl ? (
        <img
          src={game.coverUrl}
          alt=""
          crossOrigin="anonymous"
          className="h-14 w-10 shrink-0 rounded object-cover"
        />
      ) : (
        <div className="h-14 w-10 shrink-0 rounded bg-white/20" />
      )}
      <div className="min-w-0">
        <p className="truncate font-semibold">{game.title}</p>
        {game.minutes != null && (
          <p className="text-sm text-white/70">{formatMinutes(game.minutes)}</p>
        )}
        {game.userRating != null && (
          <p className="text-sm text-white/70">Rated {game.userRating}/10</p>
        )}
      </div>
    </li>
  );
}

function Bars({ values, highlight }: Readonly<{ values: number[]; highlight: number | null }>) {
  const max = Math.max(1, ...values);
  return (
    <div className="flex h-28 items-end gap-1.5" role="img" aria-label="Play time per month">
      {values.map((v, i) => (
        <div key={MONTHS[i]} className="flex h-full flex-1 flex-col items-center gap-1">
          <div className="flex w-full flex-1 items-end">
            <div
              className={`w-full rounded-sm ${highlight === i + 1 ? "bg-white" : "bg-white/40"}`}
              style={{ height: `${Math.max(4, (v / max) * 100)}%` }}
            />
          </div>
          <span className="text-[10px] text-white/70">{MONTHS[i]?.[0]}</span>
        </div>
      ))}
    </div>
  );
}

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** The cover for a card: the game it is about when it names one, otherwise the top game's. */
function coverFor(id: string, data: Wrapped): string | null {
  const { topGames } = data.play;
  const top = topGames[0]?.coverUrl ?? null;
  const own = (url: string | null | undefined) => url ?? top;
  switch (id) {
    case "taste":
      return own(topGames[1]?.coverUrl);
    case "library":
      return own(data.library.completedGames[0]?.coverUrl ?? data.library.topRated[0]?.coverUrl);
    default:
      return top ?? data.library.completedGames[0]?.coverUrl ?? null;
  }
}

export function buildWrappedCards(data: Wrapped): CardDef[] {
  return buildCardBodies(data).map((c) => ({ ...c, cover: coverFor(c.id, data) }));
}

function buildCardBodies(data: Wrapped): CardDef[] {
  const { play, library, achievements } = data;
  const cards: CardDef[] = [
    {
      id: "intro",
      label: "Intro",
      gradient: "from-blue-600 via-indigo-700 to-slate-900",
      body: (
        <>
          <Eyebrow>Questarr Wrapped</Eyebrow>
          <h2 className="text-4xl font-extrabold leading-tight">Your {data.year} in gaming</h2>
          <p className="text-white/80">Here is how your year went. Tap to see it.</p>
        </>
      ),
    },
  ];

  if (play.totalMinutes > 0) {
    cards.push({
      id: "time",
      label: "Time played",
      gradient: "from-emerald-500 via-teal-700 to-slate-900",
      body: (
        <>
          <Eyebrow>You played for</Eyebrow>
          <Big>{formatMinutes(play.totalMinutes)}</Big>
          <p className="text-white/80">
            across {play.sessionCount} session{play.sessionCount === 1 ? "" : "s"} on{" "}
            {play.activeDays} different day{play.activeDays === 1 ? "" : "s"}.
          </p>
          <Bars values={play.perMonth} highlight={play.busiestMonth?.month ?? null} />
          {play.busiestMonth && (
            <p className="text-sm text-white/80">
              Busiest month: {MONTHS[play.busiestMonth.month - 1]} (
              {formatMinutes(play.busiestMonth.minutes)})
            </p>
          )}
        </>
      ),
    });
  }

  if (play.topGames.length > 0) {
    cards.push({
      id: "top-games",
      label: "Top games",
      gradient: "from-fuchsia-600 via-purple-800 to-slate-900",
      body: (
        <>
          <Eyebrow>Your most played</Eyebrow>
          <ol className="space-y-3">
            {play.topGames.map((game, i) => (
              <GameRow key={game.id} game={game} rank={i + 1} />
            ))}
          </ol>
        </>
      ),
    });
  }

  if (play.topGenres.length > 0 || play.topPlatforms.length > 0) {
    cards.push({
      id: "taste",
      label: "Genres and platforms",
      gradient: "from-orange-500 via-rose-700 to-slate-900",
      body: (
        <>
          <Eyebrow>Your taste</Eyebrow>
          {play.topGenres[0] && (
            <div>
              <p className="text-sm text-white/70">Top genre</p>
              <p className="text-3xl font-extrabold">{play.topGenres[0].name}</p>
            </div>
          )}
          {play.topPlatforms[0] && (
            <div>
              <p className="text-sm text-white/70">Top platform</p>
              <p className="text-3xl font-extrabold">{play.topPlatforms[0].name}</p>
            </div>
          )}
          {play.topGenres.length > 1 && (
            <p className="text-sm text-white/80">
              Also:{" "}
              {play.topGenres
                .slice(1, 4)
                .map((g) => g.name)
                .join(", ")}
            </p>
          )}
        </>
      ),
    });
  }

  if (play.totalMinutes > 0) {
    cards.push({
      id: "habits",
      label: "Habits",
      gradient: "from-sky-500 via-cyan-700 to-slate-900",
      body: (
        <>
          <Eyebrow>Your habits</Eyebrow>
          <div>
            <p className="text-sm text-white/70">Longest streak</p>
            <Big>
              {play.longestStreakDays} day{play.longestStreakDays === 1 ? "" : "s"}
            </Big>
          </div>
          {play.longestSession && (
            <p className="text-white/90">
              Longest session: {formatMinutes(play.longestSession.minutes)} of{" "}
              <strong>{play.longestSession.title}</strong>.
            </p>
          )}
          {play.favoriteHour != null && (
            <p className="text-white/90">
              You play most around <strong>{hourLabel(play.favoriteHour)}</strong>.
            </p>
          )}
        </>
      ),
    });
  }

  if (library.added > 0 || library.completed > 0) {
    cards.push({
      id: "library",
      label: "Library",
      gradient: "from-amber-500 via-yellow-700 to-slate-900",
      body: (
        <>
          <Eyebrow>Your library</Eyebrow>
          <div className="flex gap-6">
            <div>
              <Big>{library.added}</Big>
              <p className="text-sm text-white/80">games added</p>
            </div>
            <div>
              <Big>{library.completed}</Big>
              <p className="text-sm text-white/80">completed</p>
            </div>
          </div>
          {library.completedGames.length > 0 && (
            <ul className="space-y-1 text-sm text-white/90">
              {library.completedGames.map((g) => (
                <li key={g.id} className="truncate">
                  {g.title}
                </li>
              ))}
            </ul>
          )}
          {library.topRated.length > 0 && (
            <p className="text-sm text-white/80">
              Best rated: {library.topRated.map((g) => `${g.title} (${g.userRating})`).join(", ")}
            </p>
          )}
        </>
      ),
    });
  }

  if (achievements.gamesWithUnlocks > 0) {
    cards.push({
      id: "achievements",
      label: "Achievements",
      gradient: "from-lime-500 via-green-700 to-slate-900",
      body: (
        <>
          <Eyebrow>Achievements</Eyebrow>
          <p className="text-lg">
            Your latest unlocks landed in <strong>{achievements.gamesWithUnlocks}</strong> game
            {achievements.gamesWithUnlocks === 1 ? "" : "s"} this year.
          </p>
          <p className="text-xs text-white/60">
            Questarr keeps only each game's latest unlock date, so earlier unlocks may not show.
          </p>
          {achievements.rarest && (
            <p className="text-white/90">
              Rarest unlocked on those games, all time: <strong>{achievements.rarest.name}</strong>{" "}
              ({achievements.rarest.percent.toFixed(1)}% of players).
            </p>
          )}
        </>
      ),
    });
  }

  cards.push({
    id: "summary",
    label: "Summary",
    gradient: "from-blue-500 via-violet-700 to-slate-900",
    body: (
      <>
        <Eyebrow>Your player type</Eyebrow>
        <h2 className="text-4xl font-extrabold">{data.playerType}</h2>
        <p className="text-white/90">{PLAYER_BLURBS[data.playerType]}</p>
        <ul className="space-y-1 text-sm text-white/90">
          {play.totalMinutes > 0 && <li>{formatMinutes(play.totalMinutes)} played</li>}
          {play.topGames[0] && <li>Top game: {play.topGames[0].title}</li>}
          {library.completed > 0 && <li>{library.completed} completed</li>}
          {library.added > 0 && <li>{library.added} games added</li>}
        </ul>
        {achievements.gamesWithUnlocks === 0 && (
          <p className="text-xs text-white/60">
            Questarr does not store achievement history per year, so only each game's latest unlock
            is counted.
          </p>
        )}
        <p className="text-xs text-white/60">Questarr Wrapped {data.year}</p>
      </>
    ),
  });
  return cards;
}

export default function WrappedPage() {
  const { toast } = useToast();
  const { search } = useViewerZone();
  const { user } = useAuth();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(defaultWrappedYear());
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [paused, setPaused] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [music, setMusic] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [reduceMotion, setReduceMotion] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.(REDUCED_MOTION).matches
  );
  const pressStart = useRef<number | null>(null);
  const swipedAt = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const touchLastY = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data, isLoading, isError } = useQuery<Wrapped>({
    // Keyed by account so a tab left open after another tab switches users never shows or
    // exports the previous account's recap.
    queryKey: ["/api/stats/wrapped", user?.id ?? null, year, search],
    // The key changes once the account is known, so waiting for it avoids a second, identical
    // request (the recap takes seconds on a big library).
    enabled: user !== null,
    // The app default never refetches; a recap must reflect sessions added since the last visit.
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stats/wrapped?year=${year}&${search}`);
      return res.json();
    },
  });

  const cards = useMemo(() => (data?.hasData ? buildWrappedCards(data) : []), [data]);
  const current = Math.max(0, Math.min(index, cards.length - 1));
  const card = cards[current];

  const go = useCallback(
    (delta: number) =>
      setIndex((i) =>
        Math.max(0, Math.min(cards.length - 1, Math.min(i, cards.length - 1) + delta))
      ),
    [cards.length]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("select, input, textarea, [contenteditable='true']")) return;
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  // The tap zones sit over the card, so a vertical drag that starts on one scrolls the card by hand.
  const onTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    const t = e.touches[0];
    if (!start || !t || !(e.target as HTMLElement).closest("button")) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) < 10 || Math.abs(dy) < Math.abs(dx)) return;
    if (scrollRef.current) scrollRef.current.scrollTop += touchLastY.current - t.clientY;
    touchLastY.current = t.clientY;
    // A scroll is not a tap: keep the click that follows from changing the card.
    swipedAt.current = Date.now();
  };

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    const end = e.changedTouches[0];
    if (!start || !end) return;
    const dx = end.clientX - start.x;
    const dy = end.clientY - start.y;
    // A mostly horizontal swipe of a thumb's length changes the card; vertical scrolling is left alone.
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swipedAt.current = Date.now();
      go(dx < 0 ? 1 : -1);
    }
  };

  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query) return;
    const onChange = () => setReduceMotion(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);

  // Music is off until the viewer turns it on (browsers block sound before a tap anyway). It
  // follows the story's own pause button and stops when the page is left.
  useEffect(() => {
    if (!music) return;
    const audio = new Audio(MUSIC_SRC);
    audio.loop = true;
    audio.volume = MUSIC_VOLUME;
    audioRef.current = audio;
    audio.play().catch(() => setMusic(false));
    return () => {
      audio.pause();
      audioRef.current = null;
    };
  }, [music]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (userPaused) audio.pause();
    else audio.play().catch(() => setMusic(false));
  }, [userPaused, music]);

  // A pause belongs to the card it was pressed on: moving on or changing year resumes playback.
  useEffect(() => {
    setUserPaused(false);
  }, [current, year]);

  const saveImage = async () => {
    if (!cardRef.current || !card) return;
    setSaving(true);
    try {
      // Export the whole card even when a dense one scrolls on a short screen. html-to-image copies
      // the scroller's computed pixel height and overflow into its clone, so the live element is
      // expanded for the capture and put back right after.
      const card_ = cardRef.current;
      const scroller = scrollRef.current;
      const fullHeight = Math.max(card_.clientHeight, scroller?.scrollHeight ?? 0);
      const previous = scroller
        ? { height: scroller.style.height, overflow: scroller.style.overflow }
        : null;
      if (scroller) {
        scroller.style.height = `${fullHeight}px`;
        scroller.style.overflow = "visible";
      }
      let url: string;
      try {
        url = await toPng(card_, {
          pixelRatio: 2,
          cacheBust: true,
          height: fullHeight,
          style: { height: `${fullHeight}px` },
        });
      } finally {
        if (scroller && previous) {
          scroller.style.height = previous.height;
          scroller.style.overflow = previous.overflow;
        }
      }
      const link = document.createElement("a");
      link.download = `questarr-wrapped-${year}-${card.id}.png`;
      link.href = url;
      link.click();
    } catch {
      toast({
        title: "Could not save the image",
        description: "A cover image may have blocked the export.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const years = [thisYear, thisYear - 1, thisYear - 2];
  const last = cards.length - 1;
  // Stories advance on their own, like Instagram; pressing and holding pauses, and people who
  // asked for less motion get manual taps only.
  const autoplay = !reduceMotion;

  // Only the tap zones pause the story, and a press held past a tap just resumes on release
  // instead of also jumping to another card. Keyboard activation has no press and always counts.
  const releasePress = () => setPaused(false);
  const zoneHandlers = (delta: number) => ({
    onPointerDown: () => {
      pressStart.current = Date.now();
      setPaused(true);
    },
    onPointerUp: releasePress,
    onPointerCancel: () => {
      pressStart.current = null;
      releasePress();
    },
    onPointerLeave: releasePress,
    onClick: (e: MouseEvent<HTMLButtonElement>) => {
      // Keyboard activation reports detail 0 and is never a held press, even if an earlier
      // pointer press was abandoned outside the zone.
      const held =
        e.detail > 0 && pressStart.current !== null && Date.now() - pressStart.current > HOLD_MS;
      pressStart.current = null;
      if (held || (e.detail > 0 && Date.now() - swipedAt.current < SWIPE_CLICK_MS)) return;
      go(delta);
    },
  });

  const yearPicker = (
    <>
      <label htmlFor="wrapped-year" className="sr-only">
        Year
      </label>
      <select
        id="wrapped-year"
        value={year}
        onChange={(e) => {
          setYear(Number(e.target.value));
          setIndex(0);
        }}
        className="h-9 rounded-md border border-white/30 bg-black/40 px-2 text-sm text-white"
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </>
  );

  if (card) {
    return (
      <section
        className="fixed inset-0 z-50 flex items-center justify-center bg-black"
        aria-label="Questarr Wrapped recap"
      >
        <div
          className="relative h-full w-full touch-pan-y select-none overflow-hidden sm:h-[min(100%,54rem)] sm:max-w-sm sm:rounded-2xl"
          onTouchStart={(e) => {
            const t = e.touches[0];
            touchStart.current = t ? { x: t.clientX, y: t.clientY } : null;
            touchLastY.current = t?.clientY ?? 0;
          }}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div
            ref={cardRef}
            data-testid="wrapped-card"
            className={`absolute inset-0 overflow-hidden bg-gradient-to-br text-white ${card.gradient}`}
            aria-live="polite"
            aria-label={`${card.label}, card ${current + 1} of ${cards.length}`}
          >
            {card.cover && (
              // Keyed per card so a hidden (failed) cover does not stay hidden on the next one.
              <div key={`${year}-${card.id}-${card.cover}`} className="absolute inset-0">
                <img
                  src={card.cover}
                  alt=""
                  crossOrigin="anonymous"
                  data-testid="wrapped-cover"
                  // A cover that fails to load (for example no CORS headers) drops the dark scrim too,
                  // so the plain gradient shows.
                  onError={(e) => {
                    const wrap = e.currentTarget.parentElement;
                    if (wrap) wrap.style.display = "none";
                  }}
                  className="absolute inset-0 h-full w-full scale-110 object-cover blur-sm"
                />
                <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/25 to-black/75" />
              </div>
            )}
            {/* The scroll area sits above the cover so a tall card scrolls over a fixed background. */}
            <div
              ref={scrollRef}
              className="relative flex h-full flex-col overflow-y-auto px-6 pb-20 pt-28"
            >
              {/* my-auto centers short cards and lets tall ones scroll from their first row. */}
              <div className="my-auto flex flex-col gap-4">{card.body}</div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Previous card"
            {...zoneHandlers(-1)}
            className="absolute bottom-20 left-0 top-24 z-10 w-1/3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          />
          <button
            type="button"
            aria-label="Next card"
            {...zoneHandlers(1)}
            className="absolute bottom-20 right-0 top-24 z-10 w-2/3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          />

          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex gap-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            {cards.map((c, i) => (
              <div key={c.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/30">
                {i < current && <div className="h-full w-full bg-white" />}
                {i === current &&
                  (autoplay && i < last ? (
                    <div
                      key={`${year}-${c.id}`}
                      data-testid="wrapped-progress"
                      className="h-full w-full origin-left bg-white"
                      style={{
                        animation: `wrapped-progress ${STORY_MS}ms linear forwards`,
                        animationPlayState: paused || userPaused || saving ? "paused" : "running",
                      }}
                      onAnimationEnd={() => go(1)}
                    />
                  ) : (
                    <div className="h-full w-full bg-white" />
                  ))}
              </div>
            ))}
          </div>

          <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 px-3 pt-[max(1.75rem,calc(env(safe-area-inset-top)+1rem))] text-white">
            <p className="text-sm font-semibold drop-shadow">Your year in gaming</p>
            <div className="flex items-center gap-2">
              {autoplay && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 text-white hover:bg-white/20 hover:text-white"
                  aria-pressed={userPaused}
                  aria-label={userPaused ? "Play story" : "Pause story"}
                  onClick={() => setUserPaused((v) => !v)}
                >
                  {userPaused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-9 w-9 text-white hover:bg-white/20 hover:text-white"
                aria-pressed={music}
                aria-label={music ? "Turn music off" : "Turn music on (music made with AI)"}
                onClick={() => setMusic((v) => !v)}
              >
                {music ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
              </Button>
              {yearPicker}
              <Button
                asChild
                variant="ghost"
                size="icon"
                className="h-9 w-9 text-white hover:bg-white/20 hover:text-white"
              >
                <Link href={routePaths.stats} aria-label="Close">
                  <X className="h-5 w-5" />
                </Link>
              </Button>
            </div>
          </div>

          <div className="absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-1 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <p className="text-[11px] text-white/70 drop-shadow">Music made with AI</p>
            <Button
              variant="secondary"
              onClick={saveImage}
              disabled={saving}
              className="bg-white/20 text-white backdrop-blur hover:bg-white/30"
            >
              {saving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Download className="mr-2 h-4 w-4" />
              )}
              Save this card as image
            </Button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="flex h-full flex-col items-center gap-4 overflow-auto p-4 md:p-6">
      <div className="flex w-full max-w-sm items-center justify-between gap-2">
        <h1 className="text-xl font-bold tracking-tight">Your year in gaming</h1>
        <div className="flex items-center gap-2 [&_select]:border-border [&_select]:bg-background [&_select]:text-foreground">
          {yearPicker}
        </div>
      </div>

      {(isLoading || user === null) && (
        <Loader2 className="mt-16 h-8 w-8 animate-spin" aria-label="Loading" />
      )}
      {isError && <p className="text-destructive">Could not load your recap.</p>}
      {data && !data.hasData && (
        <div className="mt-8 max-w-sm text-center text-muted-foreground">
          <p>Nothing to recap for {year} yet.</p>
          <p className="mt-2 text-sm">
            Track play time with the timer, Steam sync or the Playnite extension, and add games to
            your library to fill your next recap. Achievement history is not stored per year, so
            older unlocks cannot appear here.
          </p>
          <Button asChild variant="outline" className="mt-4">
            <Link href={routePaths.stats}>Back to statistics</Link>
          </Button>
        </div>
      )}
    </div>
  );
}

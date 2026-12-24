import { useCallback, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import GameCarouselSection from "@/components/GameCarouselSection";
import { apiRequest } from "@/lib/queryClient";
import { restoredListState, saveListState } from "@/lib/in-app-history";
import { type Game } from "@shared/schema";
import { type GameStatus } from "@/components/StatusBadge";

/** "Any" is sent as no filter. */
const ANY = "any";

const QUIZ_THEMES = [
  "Fantasy",
  "Science fiction",
  "Horror",
  "Survival",
  "Open world",
  "Historical",
  "Mystery",
  "Comedy",
  "Stealth",
  "Warfare",
] as const;

const QUIZ_MODES = ["Single player", "Co-operative", "Multiplayer", "Split screen"] as const;

const QUIZ_ERAS = [
  { value: "recent", label: "Recent (2020 and later)", since: 2020 },
  { value: "2010s", label: "The 2010s", since: 2010, until: 2020 },
  { value: "2000s", label: "The 2000s", since: 2000, until: 2010 },
  { value: "classics", label: "Classics (before 2000)", until: 2000 },
] as const;

interface Submission {
  answers: QuizAnswers;
  count: number;
}

interface QuizAnswers {
  genre: string;
  theme: string;
  mode: string;
  era: string;
}

const INITIAL_ANSWERS: QuizAnswers = { genre: ANY, theme: ANY, mode: ANY, era: ANY };

/** Builds the quiz endpoint URL from the answers; "any" answers add no filter. */
export function quizUrl(answers: QuizAnswers): string {
  const params = new URLSearchParams({ limit: "20" });
  if (answers.genre !== ANY) params.set("genre", answers.genre);
  if (answers.theme !== ANY) params.set("theme", answers.theme);
  if (answers.mode !== ANY) params.set("mode", answers.mode);
  const era = QUIZ_ERAS.find((e) => e.value === answers.era);
  if (era && "since" in era) params.set("since", String(era.since));
  if (era && "until" in era) params.set("until", String(era.until));
  return `/api/igdb/quiz?${params.toString()}`;
}

interface DiscoverQuizProps {
  readonly genres: ReadonlyArray<{ id: number; name: string }>;
  readonly filterGames: (games: Game[]) => Game[];
  readonly filterKey: readonly unknown[];
  readonly staleTime: number;
  readonly onStatusChange: (gameId: string, newStatus: GameStatus) => void;
  readonly onTrackGame: (game: Game) => void;
  readonly onToggleHidden: (gameId: string, hidden: boolean) => void;
}

interface QuestionProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: ReadonlyArray<{ value: string; label: string }>;
}

function Question({ id, label, value, onChange, options }: QuestionProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>No preference</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A short quiz (genre, mood, how you play, era) that turns the answers into a row of games. */
export default function DiscoverQuiz({
  genres,
  filterGames,
  filterKey,
  staleTime,
  onStatusChange,
  onTrackGame,
  onToggleHidden,
}: DiscoverQuizProps) {
  // Coming back from a game page with Back restores the answers and the shown results.
  const [restored] = useState(() => {
    const saved = restoredListState<{ answers: QuizAnswers; submitted: Submission | null }>(
      "discover-quiz"
    );
    // Entries saved by an older shape are ignored rather than crashing quizUrl.
    const valid = !!saved?.answers && (saved.submitted == null || !!saved.submitted.answers);
    return valid ? saved : undefined;
  });
  const [answers, setAnswers] = useState<QuizAnswers>(restored?.answers ?? INITIAL_ANSWERS);
  // The answers the shown results were computed from; null until the quiz is submitted. The
  // counter makes a repeated submit of the same answers fetch again, e.g. after a failure.
  const [submitted, setSubmitted] = useState<Submission | null>(restored?.submitted ?? null);
  useEffect(() => {
    saveListState("discover-quiz", { answers, submitted });
  }, [answers, submitted]);

  const set = (key: keyof QuizAnswers) => (value: string) =>
    setAnswers((prev) => ({ ...prev, [key]: value }));

  const fetchResults = useCallback(async (): Promise<Game[]> => {
    if (!submitted) return [];
    const response = await apiRequest("GET", quizUrl(submitted.answers));
    return filterGames(await response.json());
  }, [submitted, filterGames]);

  return (
    <section
      id="discover-quiz"
      className="scroll-mt-16 space-y-4"
      aria-labelledby="discover-quiz-title"
      data-testid="discover-quiz"
    >
      <div>
        <h2 id="discover-quiz-title" className="text-xl font-semibold">
          Find your next game
        </h2>
        <p className="text-sm text-muted-foreground">
          Answer a few questions and Questarr picks the best rated matches.
        </p>
      </div>
      <form
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted((prev) => ({ answers, count: (prev?.count ?? 0) + 1 }));
        }}
      >
        <Question
          id="quiz-genre"
          label="What genre?"
          value={answers.genre}
          onChange={set("genre")}
          options={genres.map((g) => ({ value: g.name, label: g.name }))}
        />
        <Question
          id="quiz-theme"
          label="What kind of world?"
          value={answers.theme}
          onChange={set("theme")}
          options={QUIZ_THEMES.map((t) => ({ value: t, label: t }))}
        />
        <Question
          id="quiz-mode"
          label="How do you play?"
          value={answers.mode}
          onChange={set("mode")}
          options={QUIZ_MODES.map((m) => ({ value: m, label: m }))}
        />
        <Question
          id="quiz-era"
          label="Which era?"
          value={answers.era}
          onChange={set("era")}
          options={QUIZ_ERAS.map((e) => ({ value: e.value, label: e.label }))}
        />
        <div className="sm:col-span-2 lg:col-span-4">
          <Button type="submit" className="min-h-11 gap-2 sm:min-h-9" data-testid="quiz-submit">
            <Sparkles className="h-4 w-4" />
            Find games
          </Button>
        </div>
      </form>
      {submitted && (
        <GameCarouselSection
          title="Your quiz picks"
          queryKey={["/api/igdb/quiz", submitted, ...filterKey]}
          queryFn={fetchResults}
          staleTime={staleTime}
          onStatusChange={onStatusChange}
          onTrackGame={onTrackGame}
          onToggleHidden={onToggleHidden}
          isDiscovery={true}
        />
      )}
    </section>
  );
}

import { coverSrc } from "@/lib/cover";
import { useState, useMemo, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import PageToolbar from "@/components/PageToolbar";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Game, type Config } from "@shared/schema";
import { cn } from "@/lib/utils";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import GameDownloadDialog from "@/components/GameDownloadDialog";
import PlannedSessions, {
  SessionChip,
  groupSessionsByDate,
  usePlannedSessions,
  type PlannedSessionDto,
} from "@/components/PlannedSessions";

type ViewMode = "year" | "month" | "week";

interface GamesByDate {
  [date: string]: Game[];
}

type SessionsByDate = Record<string, PlannedSessionDto[]>;
type TitleById = Map<string, string>;

export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Release dates are usually date-only ("YYYY-MM-DD"), but a claimed download can carry a full
// ISO datetime. Map those to the viewer's local calendar day before comparing with today.
function toLocalDateKey(releaseDate: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(releaseDate) ? releaseDate : formatDate(new Date(releaseDate));
}

function getMonthName(month: number): string {
  return new Date(2000, month, 1).toLocaleDateString(undefined, { month: "long" });
}

export function getWeekDays(date: Date): Date[] {
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1); // Adjust when day is sunday
  const monday = new Date(date);
  monday.setDate(diff);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
}

export function getDaysInMonth(year: number, month: number): Date[] {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const days: Date[] = [];

  // Add days from previous month to fill the week
  const firstDayOfWeek = firstDay.getDay();
  const daysToAdd = firstDayOfWeek === 0 ? 6 : firstDayOfWeek - 1;
  for (let i = daysToAdd; i > 0; i--) {
    const d = new Date(year, month, 1 - i);
    days.push(d);
  }

  // Add all days of current month
  for (let d = 1; d <= lastDay.getDate(); d++) {
    days.push(new Date(year, month, d));
  }

  // Add days from next month to complete the week
  const lastDayOfWeek = lastDay.getDay();
  const daysToAddEnd = lastDayOfWeek === 0 ? 0 : 7 - lastDayOfWeek;
  for (let i = 1; i <= daysToAddEnd; i++) {
    days.push(new Date(year, month + 1, i));
  }

  return days;
}

export default function CalendarPage() {
  const [viewMode, setViewMode] = useState<ViewMode>("year");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [downloadDialogOpen, setDownloadDialogOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [today, setToday] = useState(() => new Date());

  useEffect(() => {
    let timeoutId: number;
    const scheduleRefresh = () => {
      const now = new Date();
      const nextMidnight = new Date(now);
      nextMidnight.setHours(24, 0, 0, 0);
      timeoutId = window.setTimeout(() => {
        setToday(new Date());
        scheduleRefresh();
      }, nextMidnight.getTime() - now.getTime());
    };
    scheduleRefresh();
    return () => window.clearTimeout(timeoutId);
  }, []);

  const handleGameClick = (game: Game) => {
    setSelectedGame(game);
    setDownloadDialogOpen(true);
  };

  const { data: config } = useQuery<Config>({
    queryKey: ["/api/config"],
    queryFn: () => apiRequest("GET", "/api/config").then((res) => res.json()),
  });

  const { data: games = [], isLoading } = useQuery<Game[]>({
    queryKey: ["/api/games"],
  });

  const plannedSessions = usePlannedSessions();
  const sessionsByDate = useMemo(() => groupSessionsByDate(plannedSessions), [plannedSessions]);
  const titleById = useMemo(() => new Map(games.map((g) => [g.id, g.title])), [games]);

  // Games with year-only release dates use YYYY-12-31 as a placeholder
  const isYearOnlyDate = (releaseDate: string) => releaseDate.endsWith("-12-31");

  // ⚡ Bolt: Consolidate multiple O(N) array traversals (filter, filter, forEach)
  // into a single manual loop to optimize render performance and reduce allocations.
  const { wantedGames, undatedGames, gamesByDate } = useMemo(() => {
    const wanted: Game[] = [];
    const undated: Game[] = [];
    const grouped: GamesByDate = {};
    const lowercaseQuery = searchQuery?.toLowerCase() || "";

    for (const g of games) {
      if (g.status === "wanted" && g.releaseDate) {
        if (lowercaseQuery && !g.title.toLowerCase().includes(lowercaseQuery)) {
          continue;
        }

        if (isYearOnlyDate(g.releaseDate)) {
          undated.push(g);
        } else {
          wanted.push(g);

          if (!grouped[g.releaseDate]) {
            grouped[g.releaseDate] = [];
          }
          grouped[g.releaseDate]!.push(g);
        }
      }
    }

    return { wantedGames: wanted, undatedGames: undated, gamesByDate: grouped };
  }, [games, searchQuery]);

  const navigatePrevious = () => {
    const newDate = new Date(currentDate);
    if (viewMode === "year") {
      newDate.setFullYear(currentDate.getFullYear() - 1);
    } else if (viewMode === "month") {
      newDate.setMonth(currentDate.getMonth() - 1);
    } else {
      newDate.setDate(currentDate.getDate() - 7);
    }
    setCurrentDate(newDate);
  };

  const navigateNext = () => {
    const newDate = new Date(currentDate);
    if (viewMode === "year") {
      newDate.setFullYear(currentDate.getFullYear() + 1);
    } else if (viewMode === "month") {
      newDate.setMonth(currentDate.getMonth() + 1);
    } else {
      newDate.setDate(currentDate.getDate() + 7);
    }
    setCurrentDate(newDate);
  };

  const goToToday = () => {
    setCurrentDate(new Date());
  };

  const currentYearStr = currentDate.getFullYear().toString();

  const getTitle = () => {
    if (viewMode === "year") return currentDate.getFullYear().toString();
    if (viewMode === "month")
      return `${getMonthName(currentDate.getMonth())} ${currentDate.getFullYear()}`;
    const weekDays = getWeekDays(new Date(currentDate));
    return `${formatDate(weekDays[0]!)} - ${formatDate(weekDays[6]!)}`;
  };

  if (config && !config.igdb.configured) {
    return (
      <div className="h-full overflow-auto p-4 md:p-6">
        <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
          <div className="bg-muted p-4 rounded-full">
            <AlertCircle className="h-12 w-12 text-muted-foreground" />
          </div>
          <h2 className="text-2xl font-bold">IGDB Configuration Required</h2>
          <p className="text-muted-foreground max-w-md">
            To track game release dates and view the calendar, you need to configure your IGDB
            credentials in the settings.
          </p>
          <Link href="/settings">
            <Button>Go to Settings</Button>
          </Link>
        </div>
        {/* Planning sessions only needs the library, not IGDB */}
        <PlannedSessions games={games} />
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className="space-y-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Release Calendar</h1>
          <p className="text-muted-foreground text-sm mt-0.5">Track upcoming game releases</p>
        </div>
        <PageToolbar
          search={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Filter games..."
          filterPills={<span className="text-base font-semibold">{getTitle()}</span>}
          actions={
            <>
              <Button
                variant="ghost"
                size="icon"
                onClick={navigatePrevious}
                aria-label="Previous period"
              >
                <ChevronLeft className="h-5 w-5" />
              </Button>
              <Button variant="ghost" size="icon" onClick={navigateNext} aria-label="Next period">
                <ChevronRight className="h-5 w-5" />
              </Button>
              <div className="w-px h-5 bg-border" />
              <Button variant="outline" size="sm" onClick={goToToday}>
                Today
              </Button>
              <Select value={viewMode} onValueChange={(v) => setViewMode(v as ViewMode)}>
                <SelectTrigger className="w-[110px] h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="year">Year</SelectItem>
                  <SelectItem value="month">Month</SelectItem>
                  <SelectItem value="week">Week</SelectItem>
                </SelectContent>
              </Select>
            </>
          }
        />
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">Loading calendar...</div>
      ) : wantedGames.length === 0 && undatedGames.length === 0 && plannedSessions.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          No games in your wishlist. Add games to track their release dates.
        </div>
      ) : (
        <div className="space-y-6">
          {(wantedGames.length > 0 || plannedSessions.length > 0) && (
            <>
              {viewMode === "year" && (
                <YearView
                  currentDate={currentDate}
                  gamesByDate={gamesByDate}
                  sessionsByDate={sessionsByDate}
                  titleById={titleById}
                  onGameClick={handleGameClick}
                  today={today}
                />
              )}
              {viewMode === "month" && (
                <MonthView
                  currentDate={currentDate}
                  gamesByDate={gamesByDate}
                  sessionsByDate={sessionsByDate}
                  titleById={titleById}
                  onGameClick={handleGameClick}
                  today={today}
                />
              )}
              {viewMode === "week" && (
                <WeekView
                  currentDate={currentDate}
                  gamesByDate={gamesByDate}
                  sessionsByDate={sessionsByDate}
                  titleById={titleById}
                  onGameClick={handleGameClick}
                  today={today}
                />
              )}
            </>
          )}
          {viewMode === "year" && (
            <UndatedSection
              year={currentDate.getFullYear()}
              games={undatedGames.filter((g) => g.releaseDate === `${currentYearStr}-12-31`)}
              onGameClick={handleGameClick}
            />
          )}
        </div>
      )}

      <PlannedSessions games={games} />

      <GameDownloadDialog
        game={selectedGame}
        open={downloadDialogOpen}
        onOpenChange={setDownloadDialogOpen}
      />
    </div>
  );
}

function YearView({
  currentDate,
  gamesByDate,
  sessionsByDate,
  titleById,
  onGameClick,
  today,
}: {
  currentDate: Date;
  gamesByDate: GamesByDate;
  sessionsByDate: SessionsByDate;
  titleById: TitleById;
  onGameClick: (game: Game) => void;
  today: Date;
}) {
  const year = currentDate.getFullYear();
  const months = Array.from({ length: 12 }, (_, i) => i);
  const todayKey = formatDate(today);
  const currentMonthPrefix = todayKey.slice(0, 8);

  // Pre-calculate entries once outside the render loop
  const allGamesEntries = useMemo(() => Object.entries(gamesByDate), [gamesByDate]);
  const allSessionEntries = useMemo(
    () => Object.entries(sessionsByDate).sort(([a], [b]) => a.localeCompare(b)),
    [sessionsByDate]
  );

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
      {months.map((month) => {
        // Use string prefix matching for O(1) date comparison instead of expensive Date parsing
        const monthStr = (month + 1).toString().padStart(2, "0");
        const monthPrefix = `${year}-${monthStr}-`;

        let gameCount = 0;
        const gamesInMonth: [string, Game[]][] = [];
        for (const entry of allGamesEntries) {
          if (entry[0].startsWith(monthPrefix)) {
            gamesInMonth.push(entry);
            gameCount += entry[1].length;
          }
        }

        const sessionsInMonth = allSessionEntries.filter(([date]) => date.startsWith(monthPrefix));

        const isPastMonth = monthPrefix < currentMonthPrefix;

        return (
          <div
            key={month}
            className={cn(
              "bg-card border rounded-lg p-4",
              isPastMonth && "opacity-50 grayscale-[0.3]"
            )}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold">{getMonthName(month)}</h3>
              {gameCount > 0 && (
                <Badge variant="secondary" className="text-xs">
                  {gameCount}
                </Badge>
              )}
            </div>
            <div className="space-y-2">
              {sessionsInMonth.map(([date, sessions]) => (
                <div key={`session-${date}`} className="text-sm">
                  <div className="text-muted-foreground mb-1">
                    {new Date(date).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      timeZone: "UTC",
                    })}
                  </div>
                  <div className="space-y-1">
                    {sessions.map((session) => (
                      <SessionChip
                        key={session.id}
                        session={session}
                        title={titleById.get(session.gameId)}
                        muted={!isPastMonth && date < todayKey}
                      />
                    ))}
                  </div>
                </div>
              ))}
              {gamesInMonth.length > 0
                ? gamesInMonth.map(([date, games]) => (
                    <div key={date} className="text-sm">
                      <div className="text-muted-foreground mb-1">
                        {new Date(date).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          timeZone: "UTC",
                        })}
                      </div>
                      {games.map((game) => (
                        <GameBadge
                          key={game.id}
                          game={game}
                          muted={!isPastMonth && toLocalDateKey(date) < todayKey}
                          onClick={() => onGameClick(game)}
                        />
                      ))}
                    </div>
                  ))
                : sessionsInMonth.length === 0 && (
                    <p className="text-xs text-muted-foreground">No releases</p>
                  )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MonthView({
  currentDate,
  gamesByDate,
  sessionsByDate,
  titleById,
  onGameClick,
  today,
}: {
  currentDate: Date;
  gamesByDate: GamesByDate;
  sessionsByDate: SessionsByDate;
  titleById: TitleById;
  onGameClick: (game: Game) => void;
  today: Date;
}) {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const days = getDaysInMonth(year, month);
  const weekDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const todayKey = formatDate(today);

  const handleCellClick = (dateKey: string, itemsOnDay: number) => {
    if (itemsOnDay === 0) {
      setSelectedDayKey(null);
      return;
    }
    setSelectedDayKey(selectedDayKey === dateKey ? null : dateKey);
  };

  const selectedGames = selectedDayKey ? (gamesByDate[selectedDayKey] ?? []) : [];
  const selectedSessions = selectedDayKey ? (sessionsByDate[selectedDayKey] ?? []) : [];

  return (
    <div className="bg-card border rounded-lg p-2 md:p-4">
      <div className="grid grid-cols-7 gap-1 md:gap-2 mb-2">
        {weekDays.map((day) => (
          <div
            key={day}
            className="text-center font-semibold text-xs md:text-sm text-muted-foreground py-1 md:py-2"
          >
            <span className="md:hidden">{day[0]}</span>
            <span className="hidden md:inline">{day}</span>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1 md:gap-2">
        {days.map((day) => {
          const isCurrentMonth = day.getMonth() === month;
          const dateKey = formatDate(day);
          const gamesOnDay = gamesByDate[dateKey] || [];
          const sessionsOnDay = sessionsByDate[dateKey] || [];
          const itemsOnDay = gamesOnDay.length + sessionsOnDay.length;
          const isToday = todayKey === dateKey;
          const isPast = dateKey < todayKey;
          const isSelected = selectedDayKey === dateKey;
          const formattedDayLabel = day.toLocaleDateString(undefined, {
            weekday: "long",
            month: "long",
            day: "numeric",
          });
          const releaseLabel =
            gamesOnDay.length === 1 ? "1 release" : `${gamesOnDay.length} releases`;
          const sessionLabel =
            sessionsOnDay.length === 1 ? "1 session" : `${sessionsOnDay.length} sessions`;
          const mobileButtonLabel = [
            formattedDayLabel,
            gamesOnDay.length > 0 ? releaseLabel : "",
            sessionsOnDay.length > 0 ? sessionLabel : "",
          ]
            .filter(Boolean)
            .join(", ");

          return (
            <div
              key={dateKey}
              className={cn(
                "min-h-[48px] md:min-h-[120px] border rounded-lg p-1 md:p-2 transition-colors",
                !isCurrentMonth && "bg-muted/30",
                isPast && !isToday && "opacity-50 grayscale-[0.3]",
                isToday && "border-primary border-2",
                isSelected && "border-primary/60 bg-primary/5"
              )}
            >
              <button
                type="button"
                onClick={() => handleCellClick(dateKey, itemsOnDay)}
                className={cn(
                  "w-full text-left md:pointer-events-none",
                  itemsOnDay > 0 ? "cursor-pointer" : "cursor-default"
                )}
                aria-label={mobileButtonLabel}
              >
                <div
                  className={cn(
                    "text-xs md:text-sm font-medium mb-0.5 md:mb-2",
                    !isCurrentMonth && "text-muted-foreground",
                    isToday && "text-primary font-bold"
                  )}
                >
                  {day.getDate()}
                </div>
                {/* Mobile: colored dots per game */}
                {itemsOnDay > 0 && (
                  <div className="flex flex-wrap gap-0.5 md:hidden">
                    {sessionsOnDay.slice(0, 3).map((session) => (
                      <div key={session.id} className="w-1.5 h-1.5 rounded-sm bg-emerald-500" />
                    ))}
                    {gamesOnDay.slice(0, 3).map((game) => (
                      <div
                        key={game.id}
                        className={cn(
                          "w-1.5 h-1.5 rounded-full",
                          game.releaseStatus === "delayed" ? "bg-destructive" : "bg-primary"
                        )}
                      />
                    ))}
                    {gamesOnDay.length > 3 && (
                      <span className="text-[9px] leading-none text-muted-foreground">
                        +{gamesOnDay.length - 3}
                      </span>
                    )}
                  </div>
                )}
              </button>
              <div className="hidden md:block space-y-1">
                {sessionsOnDay.map((session) => (
                  <SessionChip
                    key={session.id}
                    session={session}
                    title={titleById.get(session.gameId)}
                    muted={isPast && !isToday}
                  />
                ))}
              </div>
              <div
                className="hidden md:block space-y-1"
                aria-hidden={gamesOnDay.length === 0 ? undefined : true}
              >
                {gamesOnDay.map((game) => (
                  <GameBadge
                    key={game.id}
                    game={game}
                    compact
                    muted={isPast && !isToday}
                    onClick={() => onGameClick(game)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {/* Mobile day detail — shown below grid when a day with games is tapped */}
      {selectedDayKey && selectedGames.length + selectedSessions.length > 0 && (
        <div className="mt-3 p-3 bg-muted/50 rounded-lg md:hidden">
          <p className="text-xs font-semibold text-muted-foreground mb-2">
            {new Date(selectedDayKey).toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
              timeZone: "UTC",
            })}
          </p>
          <div className="space-y-2">
            {selectedSessions.map((session) => (
              <SessionChip
                key={session.id}
                session={session}
                title={titleById.get(session.gameId)}
                muted={selectedDayKey < todayKey}
              />
            ))}
            {selectedGames.map((game) => (
              <GameBadge
                key={game.id}
                game={game}
                muted={selectedDayKey < todayKey}
                onClick={() => onGameClick(game)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function WeekView({
  currentDate,
  gamesByDate,
  sessionsByDate,
  titleById,
  onGameClick,
  today,
}: {
  currentDate: Date;
  gamesByDate: GamesByDate;
  sessionsByDate: SessionsByDate;
  titleById: TitleById;
  onGameClick: (game: Game) => void;
  today: Date;
}) {
  const weekDays = getWeekDays(new Date(currentDate));
  const todayKey = formatDate(today);

  return (
    <div className="bg-card border rounded-lg p-4">
      {/* Mobile: vertical list — one full-width row per day */}
      <div className="space-y-2 md:hidden">
        {weekDays.map((day) => {
          const dateKey = formatDate(day);
          const gamesOnDay = gamesByDate[dateKey] || [];
          const isToday = todayKey === dateKey;
          const isPast = dateKey < todayKey;
          const dayName = day.toLocaleDateString(undefined, { weekday: "short" });
          const monthName = day.toLocaleDateString(undefined, { month: "short" });

          return (
            <div
              key={dateKey}
              className={cn(
                "flex gap-3 rounded-lg border p-3",
                isToday ? "border-primary border-2" : "border-border",
                gamesOnDay.length === 0 && "opacity-60",
                isPast && !isToday && "opacity-50 grayscale-[0.3]"
              )}
            >
              {/* Date column */}
              <div className="flex w-12 shrink-0 flex-col items-center justify-center">
                <span
                  className={cn(
                    "text-xs font-semibold uppercase tracking-wide",
                    isToday ? "text-primary" : "text-muted-foreground"
                  )}
                >
                  {dayName}
                </span>
                <span className={cn("text-xl font-bold leading-tight", isToday && "text-primary")}>
                  {day.getDate()}
                </span>
                <span className="text-xs text-muted-foreground">{monthName}</span>
              </div>
              <div className="w-px shrink-0 bg-border" />
              {/* Games column */}
              <div className="flex min-w-0 flex-1 items-center">
                {gamesOnDay.length > 0 || (sessionsByDate[dateKey] ?? []).length > 0 ? (
                  <div className="w-full space-y-2">
                    {(sessionsByDate[dateKey] ?? []).map((session) => (
                      <SessionChip
                        key={session.id}
                        session={session}
                        title={titleById.get(session.gameId)}
                        muted={isPast && !isToday}
                      />
                    ))}
                    {gamesOnDay.map((game) => (
                      <GameBadge
                        key={game.id}
                        game={game}
                        muted={isPast && !isToday}
                        onClick={() => onGameClick(game)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No releases</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop: 7-column grid */}
      <div className="hidden md:grid md:grid-cols-7 md:gap-4">
        {weekDays.map((day) => {
          const dateKey = formatDate(day);
          const gamesOnDay = gamesByDate[dateKey] || [];
          const isToday = todayKey === dateKey;
          const isPast = dateKey < todayKey;
          const dayName = day.toLocaleDateString(undefined, { weekday: "short" });

          return (
            <div
              key={dateKey}
              className={cn(
                "border rounded-lg p-3",
                isToday && "border-primary border-2",
                isPast && !isToday && "opacity-50 grayscale-[0.3]"
              )}
            >
              <div className="text-center mb-3">
                <div className={cn("font-semibold", isToday && "text-primary")}>{dayName}</div>
                <div className={cn("text-2xl font-bold", isToday && "text-primary")}>
                  {day.getDate()}
                </div>
                <div className="text-xs text-muted-foreground">
                  {day.toLocaleDateString(undefined, { month: "short" })}
                </div>
              </div>
              <div className="space-y-2">
                {(sessionsByDate[dateKey] ?? []).map((session) => (
                  <SessionChip
                    key={session.id}
                    session={session}
                    title={titleById.get(session.gameId)}
                    muted={isPast && !isToday}
                  />
                ))}
                {gamesOnDay.length > 0 ? (
                  gamesOnDay.map((game) => (
                    <GameBadge
                      key={game.id}
                      game={game}
                      muted={isPast && !isToday}
                      onClick={() => onGameClick(game)}
                    />
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground text-center">No releases</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function UndatedSection({
  year,
  games,
  onGameClick,
}: {
  year: number;
  games: Game[];
  onGameClick: (game: Game) => void;
}) {
  if (games.length === 0) return null;

  return (
    <div>
      <div className="flex items-center gap-3 mb-3">
        <h2 className="text-base font-semibold text-muted-foreground">No Release Date — {year}</h2>
        <Badge variant="secondary" className="text-xs">
          {games.length}
        </Badge>
        <div className="flex-1 h-px bg-border" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2">
        {games.map((game) => (
          <GameBadge key={game.id} game={game} hideDate onClick={() => onGameClick(game)} />
        ))}
      </div>
    </div>
  );
}

function GameBadge({
  game,
  compact = false,
  hideDate = false,
  muted = false,
  onClick,
}: {
  game: Game;
  compact?: boolean;
  hideDate?: boolean;
  muted?: boolean;
  onClick?: () => void;
}) {
  const isDelayed = game.releaseStatus === "delayed";

  if (compact) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onClick}
            className={cn(
              "flex items-center gap-1 p-1 rounded hover:opacity-80 transition-opacity w-full text-left",
              isDelayed ? "bg-destructive/20 border border-destructive/30" : "bg-muted",
              muted && "opacity-50 grayscale-[0.5]"
            )}
          >
            <img
              src={coverSrc(game.coverUrl)}
              alt={game.title}
              className="w-6 h-6 rounded object-cover"
            />
            <span
              className={cn("text-xs truncate flex-1", isDelayed && "text-destructive font-medium")}
            >
              {game.title}
              {isDelayed && " (Delayed)"}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent>
          <div className="max-w-xs">
            <p className="font-semibold">{game.title}</p>
            {isDelayed && (
              <Badge variant="destructive" className="mt-1 text-xs h-4">
                Delayed
              </Badge>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              {game.releaseDate &&
                new Date(game.releaseDate).toLocaleDateString(undefined, {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  timeZone: "UTC",
                })}
            </p>
            {isDelayed && game.originalReleaseDate && (
              <p className="text-xs text-muted-foreground">
                Original:{" "}
                {new Date(game.originalReleaseDate).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                })}
              </p>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          className={cn(
            "flex items-center gap-2 p-2 rounded hover:opacity-80 transition-all w-full text-left",
            isDelayed ? "bg-destructive/10 border border-destructive/20" : "bg-muted",
            muted && "opacity-50 grayscale-[0.5]"
          )}
        >
          <img
            src={coverSrc(game.coverUrl)}
            alt={game.title}
            className="w-12 h-12 rounded object-cover flex-shrink-0"
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1">
              <p className={cn("text-sm font-medium truncate", isDelayed && "text-destructive")}>
                {game.title}
              </p>
              {isDelayed && (
                <Badge variant="destructive" className="text-xs h-4 px-1">
                  Delayed
                </Badge>
              )}
            </div>
            {!hideDate && (
              <p className="text-xs text-muted-foreground">
                {game.releaseDate &&
                  new Date(game.releaseDate).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    timeZone: "UTC",
                  })}
              </p>
            )}
          </div>
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <div className="max-w-xs">
          <p className="font-semibold">{game.title}</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {hideDate
              ? "Release date TBD"
              : game.releaseDate
                ? new Date(game.releaseDate).toLocaleDateString(undefined, {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                    timeZone: "UTC",
                  })
                : null}
          </p>
          {isDelayed && (
            <div className="flex flex-col gap-0.5 mt-1">
              <Badge variant="destructive" className="w-fit text-xs h-4">
                Delayed
              </Badge>
              {game.originalReleaseDate && (
                <p className="text-xs text-muted-foreground">
                  Was originally scheduled for:{" "}
                  {new Date(game.originalReleaseDate).toLocaleDateString(undefined, {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                    timeZone: "UTC",
                  })}
                </p>
              )}
            </div>
          )}
          {game.summary && (
            <p className="text-xs text-muted-foreground mt-1 line-clamp-3">{game.summary}</p>
          )}
          <div className="flex flex-wrap gap-1 mt-2">
            {game.genres?.slice(0, 3).map((genre) => (
              <Badge key={genre} variant="secondary" className="text-xs">
                {genre}
              </Badge>
            ))}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

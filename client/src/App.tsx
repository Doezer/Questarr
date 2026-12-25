import { Router as WouterRouter, Switch, Route, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import AppSidebar from "@/components/AppSidebar";
import Header from "@/components/Header";
import MobileBottomNav from "@/components/MobileBottomNav";
import SoundtrackMiniPlayer from "@/components/SoundtrackMiniPlayer";
import SpotifyMiniPlayer from "@/components/SpotifyMiniPlayer";
import { SpotifyPlayerProvider, useSpotifyPlayer } from "@/lib/spotify-player";
import { SoundtrackPlayerProvider, useSoundtrackPlayer } from "@/lib/soundtrack-player";
import { useSoundtrackSettings } from "@/lib/soundtrack-settings";
import { setHoverPreviewAllowed } from "@/lib/hover-preview";
import SetupWizardPrompt from "@/components/SetupWizardPrompt";
import { getPageTitle } from "@/components/navigation-items";
import { useBackgroundNotifications } from "@/hooks/use-background-notifications";
import { useGameUpdatedSocket } from "@/hooks/use-game-updated-socket";
import { usePlaySessionsSocket } from "@/hooks/use-play-sessions-socket";
import { AuthProvider, useAuth } from "@/lib/auth";
import { Suspense, lazy, useEffect, useLayoutEffect, useRef } from "react";
import LoadingFallback from "@/components/LoadingFallback";
import { ThemeProvider } from "next-themes";
import "@/lib/in-app-history";
import { routerBase } from "@/lib/app-path";
import { authRoute, gameDetailsRoutePattern, routePaths, settingsRoutePattern } from "@/lib/routes";
import { applyThemeClass, migrateLegacyTheme } from "@/lib/theme-mode";
import { GHOST_UNLOCK_KEY } from "@/lib/ghost-mode";

// ⚡ Bolt: Code splitting with React.lazy
// This reduces the initial bundle size by loading pages only when needed.
const Library = lazy(() => import("@/components/Library"));
const DiscoverPage = lazy(() => import("@/pages/discover"));
const SearchPage = lazy(() => import("@/pages/search"));
const DownloadsPage = lazy(() => import("@/pages/downloads"));
const IndexersPage = lazy(() => import("@/pages/indexers"));
const DownloadersPage = lazy(() => import("@/pages/downloaders"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const NotFound = lazy(() => import("@/pages/not-found"));
const CalendarPage = lazy(() => import("@/pages/calendar"));
const WishlistPage = lazy(() => import("@/pages/wishlist"));
const PlayingPage = lazy(() => import("@/pages/playing"));
const CollectionsPage = lazy(() => import("@/pages/collections"));
const LibraryImportPage = lazy(() => import("@/pages/library-import"));
const XrelReleasesPage = lazy(() => import("@/pages/xrel-releases"));
const RssPage = lazy(() => import("@/pages/rss"));
const LoginPage = lazy(() => import("@/pages/auth/login"));
const SetupPage = lazy(() => import("@/pages/auth/setup"));
const SetupWizardPage = lazy(() => import("@/pages/setup-wizard"));
const StatsPage = lazy(() => import("@/pages/stats"));
const WrappedPage = lazy(() => import("@/pages/wrapped"));
const LogsPage = lazy(() => import("@/pages/logs"));
const ImportHistoryPage = lazy(() => import("@/pages/import-history"));
const ActivityHistoryPage = lazy(() => import("@/pages/activity-history"));
const ActivityBlocklistPage = lazy(() => import("@/pages/activity-blocklist"));
const SystemTasksPage = lazy(() => import("@/pages/system-tasks"));
const SystemBackupsPage = lazy(() => import("@/pages/system-backups"));
const SystemDiagnosticsPage = lazy(() => import("@/pages/system-diagnostics"));
const SpotifyCallbackPage = lazy(() => import("@/pages/spotify-callback"));
const PlayPage = lazy(() => import("@/pages/play"));
const GameDetailsPage = lazy(() => import("@/pages/game-details"));

// Konami code: an undocumented shortcut into the /play easter egg.
const KONAMI_CODE = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "KeyB",
  "KeyA",
];

function matchesStep(event: KeyboardEvent, step: string): boolean {
  if (step.startsWith("Key")) {
    return event.key.toLowerCase() === step.slice(3).toLowerCase();
  }
  return event.code === step;
}

function useKonamiCode(onActivate: () => void) {
  // Keep the listener bound once; read the latest callback through a ref instead of
  // re-subscribing every render (onActivate is typically a fresh inline closure).
  const onActivateRef = useRef(onActivate);
  useEffect(() => {
    onActivateRef.current = onActivate;
  }, [onActivate]);

  useEffect(() => {
    let progress = 0;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      ) {
        progress = 0;
        return;
      }

      // A bare modifier keydown (e.g. Shift held to type an uppercase letter) fires its
      // own keydown before the letter's — ignore it instead of letting it reset progress.
      if (
        event.key === "Shift" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Meta"
      ) {
        return;
      }

      // Holding a key a moment too long triggers an OS auto-repeat keydown for the same
      // key — ignore repeats so an accidental hold doesn't reset progress.
      if (event.repeat) {
        return;
      }

      if (matchesStep(event, KONAMI_CODE[progress]!)) {
        progress++;
      } else {
        // A mistyped repeat of the first key shouldn't force restarting the whole sequence.
        progress = matchesStep(event, KONAMI_CODE[0]!) ? 1 : 0;
      }
      if (progress === KONAMI_CODE.length) {
        progress = 0;
        onActivateRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}

function Router() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <Switch>
        <Route path={routePaths.login} component={LoginPage} />
        <Route path={routePaths.setup} component={SetupPage} />
        <Route path={routePaths.setupWizard} component={SetupWizardPage} />
        <Route path={routePaths.play} component={PlayPage} />
        <Route path={routePaths.spotifyCallback} component={SpotifyCallbackPage} />
        <Route path={routePaths.library} component={Library} />
        <Route path={gameDetailsRoutePattern} component={GameDetailsPage} />
        <Route path={routePaths.discover} component={DiscoverPage} />
        <Route path={routePaths.search} component={SearchPage} />
        <Route path={routePaths.downloads} component={DownloadsPage} />
        <Route path={routePaths.indexers} component={IndexersPage} />
        <Route path={routePaths.downloaders} component={DownloadersPage} />
        <Route path={settingsRoutePattern} component={SettingsPage} />
        <Route path={routePaths.calendar} component={CalendarPage} />
        <Route path={routePaths.wishlist} component={WishlistPage} />
        <Route path={routePaths.playing} component={PlayingPage} />
        <Route path={routePaths.collections} component={CollectionsPage} />
        <Route path={routePaths.libraryImport} component={LibraryImportPage} />
        <Route path={routePaths.xrel} component={XrelReleasesPage} />
        <Route path={routePaths.rss} component={RssPage} />
        <Route path={routePaths.stats} component={StatsPage} />
        <Route path={routePaths.wrapped} component={WrappedPage} />
        <Route path={routePaths.logs} component={LogsPage} />
        <Route path={routePaths.importHistory} component={ImportHistoryPage} />
        <Route path={routePaths.activityHistory} component={ActivityHistoryPage} />
        <Route path={routePaths.activityBlocklist} component={ActivityBlocklistPage} />
        <Route path={routePaths.systemTasks} component={SystemTasksPage} />
        <Route path={routePaths.systemBackups} component={SystemBackupsPage} />
        <Route path={routePaths.systemDiagnostics} component={SystemDiagnosticsPage} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function AppContent() {
  // Enable background notifications for downloads
  useBackgroundNotifications();
  useGameUpdatedSocket();
  usePlaySessionsSocket();

  return <Router />;
}

/** Stops the players when the account changes or soundtrack features are switched off. */
function SoundtrackSessionGuard() {
  const { user } = useAuth();
  const { close } = useSoundtrackPlayer();
  const { close: closeSpotify } = useSpotifyPlayer();
  const lastUserId = useRef<string | null>(null);
  const userId = user?.id ?? null;
  useEffect(() => {
    if (lastUserId.current !== null && lastUserId.current !== userId) {
      close();
      closeSpotify();
    }
    lastUserId.current = userId;
  }, [userId, close, closeSpotify]);

  const settings = useSoundtrackSettings({ active: !!userId });
  // Off only once the answer says so, not while it is loading.
  const switchedOff = !!userId && !settings.enabled;
  const wasOn = useRef(false);
  useEffect(() => {
    if (switchedOff && wasOn.current) {
      close();
      closeSpotify();
    }
    wasOn.current = !switchedOff;
  }, [switchedOff, close, closeSpotify]);
  useEffect(() => {
    setHoverPreviewAllowed(!!userId && settings.hoverPreview);
  }, [userId, settings.hoverPreview]);
  return null;
}

function AppShell() {
  const [location, navigate] = useLocation();

  useKonamiCode(() => navigate(routePaths.play));

  // Apply the selected theme on load. useLayoutEffect (rather than useEffect) so the class
  // is applied before paint, avoiding a flash of the default theme.
  useLayoutEffect(() => {
    let ghostUnlocked = false;
    try {
      ghostUnlocked = localStorage.getItem(GHOST_UNLOCK_KEY) === "true";
    } catch {
      // Storage unavailable (quota exceeded, private browsing, disabled) — fall back to
      // the default (locked) state rather than aborting theme startup.
    }
    const theme = migrateLegacyTheme(ghostUnlocked);
    applyThemeClass(theme);
  }, []);

  // Custom sidebar width for the application
  const style = {
    "--sidebar-width": "16rem", // 256px for navigation
    "--sidebar-width-icon": "4rem", // default icon width
  };

  // If on login, setup, or the hidden /play easter egg, render simplified layout without sidebar/header
  if (authRoute(location) || location === routePaths.play) {
    return (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
          <AuthProvider>
            <SoundtrackPlayerProvider>
              <SpotifyPlayerProvider>
                <SoundtrackSessionGuard />
                <Router />
                <Toaster />
              </SpotifyPlayerProvider>
            </SoundtrackPlayerProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
        <AuthProvider>
          <SoundtrackPlayerProvider>
            <SpotifyPlayerProvider>
              <SoundtrackSessionGuard />
              <TooltipProvider>
                <SidebarProvider style={style as React.CSSProperties}>
                  <div className="flex h-screen w-full overflow-hidden">
                    <AppSidebar activeItem={location} onNavigate={navigate} />
                    <div className="flex flex-col flex-1 min-w-0">
                      <Header title={getPageTitle(location)} />
                      <SetupWizardPrompt />
                      <main className="flex-1 overflow-hidden pb-[calc(4.5rem+env(safe-area-inset-bottom)+var(--soundtrack-dock-h,0px)+var(--spotify-dock-h,0px))] md:pb-[calc(var(--soundtrack-dock-h,0px)+var(--spotify-dock-h,0px))]">
                        <AppContent />
                      </main>
                    </div>
                    <MobileBottomNav activeItem={location} onNavigate={navigate} />
                  </div>
                </SidebarProvider>
                <SoundtrackMiniPlayer />
                <SpotifyMiniPlayer />
                <Toaster />
              </TooltipProvider>
            </SpotifyPlayerProvider>
          </SoundtrackPlayerProvider>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function App() {
  return (
    <WouterRouter {...(routerBase !== undefined ? { base: routerBase } : {})}>
      <AppShell />
    </WouterRouter>
  );
}

export default App;

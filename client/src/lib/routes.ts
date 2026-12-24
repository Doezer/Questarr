import { SETTINGS_PAGES, settingsPagePath } from "@/lib/settings-pages";

export const routePaths = {
  login: "/login",
  setup: "/setup",
  setupWizard: "/setup-wizard",
  play: "/play",
  spotifyCallback: "/spotify-callback",
  library: "/",
  discover: "/discover",
  search: "/search",
  downloads: "/downloads",
  indexers: "/indexers",
  downloaders: "/downloaders",
  settings: "/settings",
  calendar: "/calendar",
  wishlist: "/wishlist",
  playing: "/playing",
  collections: "/collections",
  libraryImport: "/library-import",
  xrel: "/xrel",
  rss: "/rss",
  stats: "/stats",
  wrapped: "/wrapped",
  logs: "/logs",
  importHistory: "/activity/imports",
  activityHistory: "/activity/history",
  activityBlocklist: "/activity/blocklist",
  systemTasks: "/system/tasks",
  systemBackups: "/system/backups",
  systemDiagnostics: "/system/diagnostics",
} as const;

/** Wouter pattern for the settings page and its sections (/settings/<section>). */
export const settingsRoutePattern = "/settings/:section?";

/** Wouter pattern for the per-game details page. */
export const gameDetailsRoutePattern = "/games/:id";

/** Recognize auth pages in the already-decoded path returned by Wouter's useLocation. */
export function authRoute(path: string): "login" | "setup" | null {
  const route = /^\/(login|setup)\/?$/i.exec(path)?.[1]?.toLowerCase();
  return route === "login" || route === "setup" ? route : null;
}

/** Path of the details page for a library game or a Discover game (`igdb-<id>`). */
export function gameDetailsPath(gameId: string): string {
  return `/games/${encodeURIComponent(gameId)}`;
}

export const appRoutePaths = [
  routePaths.login,
  routePaths.setup,
  routePaths.setupWizard,
  routePaths.spotifyCallback,
  routePaths.library,
  routePaths.discover,
  routePaths.search,
  routePaths.downloads,
  routePaths.indexers,
  routePaths.downloaders,
  routePaths.settings,
  ...SETTINGS_PAGES.map((page) => settingsPagePath(page.slug)),
  routePaths.calendar,
  routePaths.wishlist,
  routePaths.playing,
  routePaths.collections,
  routePaths.libraryImport,
  routePaths.xrel,
  routePaths.rss,
  routePaths.stats,
  routePaths.wrapped,
  routePaths.logs,
  routePaths.importHistory,
  routePaths.activityHistory,
  routePaths.activityBlocklist,
  routePaths.systemTasks,
  routePaths.systemBackups,
  routePaths.systemDiagnostics,
] as const;

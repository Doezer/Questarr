import { LibraryImportPanel, type LibraryImportConfig } from "@/components/LibraryImportPanel";

const STEAM_IMPORT: LibraryImportConfig = {
  id: "steam-library-import",
  provider: "Steam",
  where: "in Steam",
  title: "Import owned Steam games",
  description:
    "Import your whole library in one go. New games are added as Owned; existing progress, statuses and files stay unchanged. This action does not start downloads.",
  requirements:
    "Requires a saved Steam ID, a Steam Web API key, configured IGDB, and public Steam Game details. Only exact Steam-to-IGDB matches are imported. Separate from wishlist sync.",
  apiBase: "/api/steam/library",
  idKey: "steamAppId",
  bodyKey: "appIds",
  completedKey: "completedAppIds",
};

export function SteamLibraryImport({ embedded = false }: Readonly<{ embedded?: boolean }>) {
  return <LibraryImportPanel config={STEAM_IMPORT} embedded={embedded} />;
}

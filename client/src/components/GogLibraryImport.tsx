import { LibraryImportPanel, type LibraryImportConfig } from "@/components/LibraryImportPanel";

const GOG_IMPORT: LibraryImportConfig = {
  id: "gog-library-import",
  provider: "GOG",
  where: "on GOG",
  title: "Import owned GOG games",
  description:
    "Import the games you own on GOG. New games are added as Owned; games already in your library (from Playnite, Steam or by hand), existing progress, statuses and files stay unchanged. This action does not start downloads.",
  requirements:
    "Uses the GOG account connected in Settings → Achievements → GOG, so connect it there first. Requires configured IGDB. Soundtracks, art books and other extras are skipped, and only exact GOG-to-IGDB title matches are imported.",
  apiBase: "/api/gog/library",
  idKey: "gogProductId",
  bodyKey: "productIds",
  completedKey: "completedIds",
};

export function GogLibraryImport({ embedded = false }: Readonly<{ embedded?: boolean }>) {
  return <LibraryImportPanel config={GOG_IMPORT} embedded={embedded} />;
}

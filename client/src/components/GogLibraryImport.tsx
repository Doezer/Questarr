import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { AchievementAccountStatus } from "@/components/AchievementAccountSync";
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
  // The panel keeps its preview and selection in local state: start over when the connected GOG
  // account changes, so a selection made for the old account is never submitted for the new one.
  const { data: account, isPending } = useQuery<AchievementAccountStatus>({
    queryKey: ["/api/gog-achievements"],
    queryFn: async () => (await apiRequest("GET", "/api/gog-achievements")).json(),
  });
  // Wait for the account to load, so the first answer is not mistaken for an account change.
  if (isPending) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Checking your GOG connection…
      </p>
    );
  }
  return (
    <LibraryImportPanel
      key={account?.username ?? "no-account"}
      config={GOG_IMPORT}
      embedded={embedded}
    />
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { LibraryImportPanel, type LibraryImportConfig } from "@/components/LibraryImportPanel";

const ROMM_IMPORT: LibraryImportConfig = {
  id: "romm-library-import",
  provider: "RomM",
  where: "in RomM",
  title: "Import games from RomM",
  description:
    "Import the games in your RomM library. New games are added as Owned and linked to your ROM files in place. Existing games, progress and statuses stay unchanged. Nothing is moved, renamed or downloaded.",
  requirements:
    "Enable RomM in Settings → Import → RomM first. Requires configured IGDB. Regional and revision duplicates of a ROM are grouped as one game. ROMs RomM has not matched to IGDB are skipped.",
  apiBase: "/api/romm/library",
  idKey: "rommGameId",
  bodyKey: "rommGameIds",
  completedKey: "completedIds",
};

export function RommLibraryImport({ embedded = false }: Readonly<{ embedded?: boolean }>) {
  const { data, isPending, isError } = useQuery<{ connected: boolean }>({
    queryKey: ["/api/romm/library/status"],
    queryFn: async () => (await apiRequest("GET", "/api/romm/library/status")).json(),
    retry: false,
    // Saving the RomM settings elsewhere must be seen on the next visit to this tab.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  if (isPending) {
    return (
      <output className="block text-sm text-muted-foreground">
        Checking your RomM connection…
      </output>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not check the RomM connection. Reload the page and try again.
      </p>
    );
  }
  const connected = data.connected;
  return (
    <LibraryImportPanel
      config={ROMM_IMPORT}
      embedded={embedded}
      canPreview={connected}
      header={
        connected ? undefined : (
          <p className="text-sm text-muted-foreground">
            RomM is not connected.{" "}
            <Link href="/settings/import" className="text-primary underline">
              Enable it in Settings → Import → RomM
            </Link>
            .
          </p>
        )
      }
    />
  );
}

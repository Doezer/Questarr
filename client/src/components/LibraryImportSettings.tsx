import { Download } from "lucide-react";
import { SettingsCard } from "@/components/ui/settings-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SteamLibraryImport } from "@/components/SteamLibraryImport";
import { ItchLibraryImport } from "@/components/ItchLibraryImport";
import { GogLibraryImport } from "@/components/GogLibraryImport";
import { RommLibraryImport } from "@/components/RommLibraryImport";

const SOURCES = [
  { id: "steam", label: "Steam", Content: SteamLibraryImport },
  { id: "itch", label: "itch.io", Content: ItchLibraryImport },
  { id: "gog", label: "GOG", Content: GogLibraryImport },
  { id: "romm", label: "RomM", Content: RommLibraryImport },
] as const;

/** Every library import in one card, one tab per store. */
export function LibraryImportSettings() {
  return (
    <SettingsCard
      id="library-import"
      icon={Download}
      title="Import your library"
      description="Add the games you own on a store or in RomM to Questarr as Owned. Games already in your library are left unchanged, and nothing is downloaded."
    >
      <Tabs defaultValue="steam" className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start" aria-label="Library import sources">
          {SOURCES.map(({ id, label }) => (
            <TabsTrigger key={id} value={id}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {SOURCES.map(({ id, Content }) => (
          <TabsContent
            key={id}
            value={id}
            // Keep every source mounted so a preview or a typed key survives a tab switch.
            forceMount
            className="mt-0 data-[state=inactive]:hidden"
          >
            <Content embedded />
          </TabsContent>
        ))}
      </Tabs>
    </SettingsCard>
  );
}

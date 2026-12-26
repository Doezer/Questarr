import { Trophy } from "lucide-react";
import { SettingsCard } from "@/components/ui/settings-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SteamAchievementsSync } from "@/components/SteamAchievementsSync";
import { RetroAchievementsSync } from "@/components/RetroAchievementsSync";
import { PsnAchievementsSync } from "@/components/PsnAchievementsSync";
import { XboxAchievementsSync } from "@/components/XboxAchievementsSync";
import { GogAchievementsSync } from "@/components/GogAchievementsSync";

const SOURCES = [
  { id: "steam", label: "Steam", Content: SteamAchievementsSync },
  { id: "retroachievements", label: "RetroAchievements", Content: RetroAchievementsSync },
  { id: "playstation", label: "PlayStation", Content: PsnAchievementsSync },
  { id: "xbox", label: "Xbox", Content: XboxAchievementsSync },
  { id: "gog", label: "GOG", Content: GogAchievementsSync },
] as const;

/** Every achievement source in one card, one tab per source. */
export function AchievementsSettings() {
  return (
    <SettingsCard
      id="achievements-config"
      icon={Trophy}
      title="Achievements"
      description="Keep the achievement and trophy progress of your games up to date, one source per tab."
    >
      <Tabs defaultValue="steam" className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start" aria-label="Achievement sources">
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
            // Keep every source mounted so unsaved credentials survive a tab switch.
            forceMount
            className="mt-0 data-[state=inactive]:hidden"
          >
            <Content />
          </TabsContent>
        ))}
      </Tabs>
    </SettingsCard>
  );
}

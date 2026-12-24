import { createContext, memo, useContext } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { pickProfile } from "@/lib/hardware-fit";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import {
  checkHardware,
  currentRequirements,
  type ComponentKey,
  type ComponentLevel,
  type HardwareVerdict,
} from "@shared/hardware-check";
import database from "@shared/data/hardware-db.json";
import type { Game, HardwareProfile } from "@shared/schema";
import type { RequirementSet } from "@shared/system-requirements";

const GOOD = "border-emerald-500 text-emerald-400";
const OK = "border-amber-500 text-amber-400";
const BAD = "border-red-500 text-red-400";
const NEUTRAL = "border-border text-muted-foreground";

const VERDICTS: Record<HardwareVerdict, { label: string; className: string }> = {
  meets_recommended: { label: "Meets recommended", className: GOOD },
  meets_minimum: { label: "Meets minimum", className: OK },
  below_minimum: { label: "Below minimum", className: BAD },
  insufficient_disk: { label: "Not enough space", className: BAD },
  unknown: { label: "Can't tell", className: NEUTRAL },
  deck_verified: { label: "Deck Verified", className: GOOD },
  deck_playable: { label: "Deck Playable", className: OK },
  deck_unsupported: { label: "Deck Unsupported", className: BAD },
};

// Covers are narrow on a phone, where the full label would sit on the card's other buttons.
const SHORT_LABELS: Partial<Record<HardwareVerdict, string>> = {
  meets_recommended: "Rec.",
  meets_minimum: "Min.",
  below_minimum: "Below",
  insufficient_disk: "No space",
  deck_verified: "Verified",
  deck_playable: "Playable",
  deck_unsupported: "No Deck",
};

const COMPONENTS: Record<ComponentKey, string> = {
  cpu: "CPU",
  gpu: "GPU",
  ram: "RAM",
  vram: "VRAM",
  disk: "Disk",
};

const LEVELS: Record<ComponentLevel, { label: string; className: string }> = {
  recommended: { label: "recommended", className: GOOD },
  minimum: { label: "minimum", className: OK },
  below: { label: "below", className: BAD },
  unknown: { label: "unknown", className: NEUTRAL },
};

/** The profile the library is filtering on, so the cover badges agree with it. */
export const SelectedHardwareProfile = createContext<string | null>(null);

export function useHardwareProfiles() {
  return useQuery<HardwareProfile[]>({ queryKey: ["/api/hardware-profiles"] });
}

/** Verdict for the selected profile (else the default, else the first), shown on a game cover. */
export const HardwareCardBadge = memo(function HardwareCardBadge({
  game,
  compact = false,
}: Readonly<{ game: Game; compact?: boolean }>) {
  const { data } = useHardwareProfiles();
  const profiles = Array.isArray(data) ? data : [];
  const profile = pickProfile(profiles, useContext(SelectedHardwareProfile));
  const check = profile ? checkHardware(game, profile, database) : null;
  // "Can't tell" on every other cover would be noise; the details page explains it.
  if (!profile || !check || check.verdict === "unknown") return null;

  const verdict = VERDICTS[check.verdict];
  return (
    <Badge
      variant="outline"
      className={cn("gap-1 bg-background/90 text-xs", verdict.className)}
      title={`${profile.name}: ${verdict.label} (estimate)`}
      data-testid={`badge-hardware-${game.id}`}
    >
      <Cpu className="h-3 w-3" aria-hidden="true" />
      <span className={cn(!compact && "sm:hidden")}>{SHORT_LABELS[check.verdict]}</span>
      <span className={cn("sr-only", !compact && "sm:not-sr-only")}>{verdict.label}</span>
    </Badge>
  );
});

function gigabytes(mb: number | null): string | null {
  if (mb === null) return null;
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`;
}

function requirementLines(set: RequirementSet): [string, string][] {
  const lines: [string, string | null][] = [
    ["OS", set.os],
    ["CPU", set.cpu],
    ["GPU", set.gpu],
    ["RAM", gigabytes(set.ramMb)],
    ["VRAM", gigabytes(set.vramMb)],
    ["Disk", gigabytes(set.diskMb)],
    ["Notes", set.notes],
  ];
  return lines.flatMap(([label, value]) => (value ? [[label, value] as [string, string]] : []));
}

/** Per-profile verdicts and Steam's published requirements on the game details page. */
export default function HardwareCheckPanel({ game }: Readonly<{ game: Game }>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useHardwareProfiles();
  const profiles = Array.isArray(data) ? data : [];
  const requirements = currentRequirements(game);

  const refresh = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/games/${game.id}/requirements/refresh`);
      return (await res.json()) as Game;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      toast({ title: "Steam requirements checked" });
    },
    onError: () =>
      toast({
        title: "Could not get the requirements",
        description: "Steam could not be reached.",
        variant: "destructive",
      }),
  });

  if (game.steamAppId == null && !requirements) return null;

  return (
    <section aria-labelledby={`hardware-check-${game.id}`} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id={`hardware-check-${game.id}`} className="text-sm font-semibold">
          Will it run?
        </h3>
        {game.steamAppId != null && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <RefreshCw
              className={cn("h-3 w-3", refresh.isPending && "motion-safe:animate-spin")}
              aria-hidden="true"
            />
            Check requirements
          </Button>
        )}
      </div>

      {isPending && <p className="text-sm text-muted-foreground">Loading hardware profiles...</p>}
      {isError && (
        <p className="text-sm text-destructive">Could not load your hardware profiles.</p>
      )}
      {!isPending && !isError && profiles.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Add a hardware profile in Settings to compare it with this game.
        </p>
      )}
      <ul className="space-y-2">
        {profiles.map((profile) => {
          const check = checkHardware(game, profile, database);
          if (!check) return null;
          const verdict = VERDICTS[check.verdict];
          return (
            <li key={profile.id} className="rounded-md border p-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">{profile.name}</span>
                <Badge variant="outline" className={cn("text-xs", verdict.className)}>
                  {verdict.label}
                </Badge>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {check.components.map(({ component, level }) => (
                  <Badge
                    key={component}
                    variant="outline"
                    className={cn("text-xs font-normal", LEVELS[level].className)}
                  >
                    {COMPONENTS[component]}: {LEVELS[level].label}
                  </Badge>
                ))}
              </div>
            </li>
          );
        })}
      </ul>

      {requirements ? (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 text-muted-foreground">
            Steam requirements
          </summary>
          <div className="grid gap-3 pt-1 sm:grid-cols-2">
            {(["minimum", "recommended"] as const).map((key) => {
              const set = requirements[key];
              return (
                set && (
                  <div key={key}>
                    <p className="font-medium capitalize">{key}</p>
                    <dl>
                      {requirementLines(set).map(([label, value]) => (
                        <div key={label}>
                          <dt className="inline text-muted-foreground">{label}: </dt>
                          <dd className="inline">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )
              );
            })}
          </div>
          <p className="pt-2 text-xs text-muted-foreground">
            Verdicts are estimates from the published requirements and Blender Open Data scores.
          </p>
        </details>
      ) : (
        <p className="text-sm text-muted-foreground">No requirements stored for this game yet.</p>
      )}
    </section>
  );
}

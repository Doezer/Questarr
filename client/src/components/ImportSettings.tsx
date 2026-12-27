import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Loader2, FolderOpen, ArrowRight, Folder, Link, Copy, MoveRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import type { ImportConfig, UpgradeReplaceMode, UserSettings } from "@shared/schema";
import { selectedPlatformNames as resolveSelectedPlatformNames } from "@shared/platforms";
import { PathMappingSettings } from "./PathMappingSettings";
import { FileBrowser } from "./FileBrowser";
import { RommSettings } from "./RommSettings";
import { RetromSettings } from "./RetromSettings";
import { MediaServerSettings } from "./MediaServerSettings";
import { GaseousSettings } from "./GaseousSettings";
import { GameVaultSettings } from "./GameVaultSettings";
import { LANCommanderSettings } from "./LANCommanderSettings";
import { validatePattern } from "@shared/naming";
import { NamingPatternEditor } from "./NamingPatternEditor";
import SecurityScanSettings from "./SecurityScanSettings";

// The previous version is only touched once the new one is imported; a failed import puts
// it back.
const UPGRADE_REPLACE_HELP: Record<UpgradeReplaceMode, string> = {
  off: "A new full release of a game you own is imported next to the old one, or waits for your review when both would use the same folder.",
  archive:
    "Once the new release is imported, the old one is moved to .questarr-replaced in your library root. Empty that folder yourself.",
  delete:
    "Once the new release is imported, the old one is deleted from your library. This cannot be undone.",
};

type HardlinkPairCheck = {
  sourcePath: string;
  targetPath: string;
  supported: boolean;
  sameDevice: boolean;
  reason?: string;
};

type HardlinkCapabilityResult = {
  targetRoot: string;
  supportedForAll: boolean | null;
  checkedSources: HardlinkPairCheck[];
  reason?: string;
};

type HardlinkCapabilityResponse = {
  generic: HardlinkCapabilityResult;
};

export default function ImportSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Queries
  const { data: config, isLoading: configLoading } = useQuery<ImportConfig>({
    queryKey: ["/api/imports/config"],
  });
  const { data: hardlinkCapability } = useQuery<HardlinkCapabilityResponse>({
    queryKey: ["/api/imports/hardlink/check"],
  });
  // Read-only mirror of the Platforms card (Appearance tab), which owns this setting.
  const { data: userSettings } = useQuery<UserSettings>({
    queryKey: ["/api/settings"],
  });
  const { data: igdbPlatforms = [], isLoading: platformsLoading } = useQuery<
    { id: number; name: string }[]
  >({
    queryKey: ["/api/igdb/platforms"],
  });
  const selectedPlatformNames = resolveSelectedPlatformNames(
    igdbPlatforms,
    userSettings?.importPlatformIds
  );
  const selectedPlatformLabels = igdbPlatforms
    .filter((platform) => selectedPlatformNames.has(platform.name))
    .map((platform) => platform.name);
  // `selectedPlatformNames` returns every platform for an empty selection, so
  // its size cannot tell an unrestricted selection from a restricted one. Read
  // the restriction straight off the stored ids; otherwise the summary below
  // calls an active selection unrestricted, and an unrestricted one
  // "Eligible: <every platform>".
  const restrictedPlatformIds = Array.isArray(userSettings?.importPlatformIds)
    ? userSettings.importPlatformIds
    : [];
  // Platform ids can outlive an IGDB entry, and the list may still be loading,
  // so an active restriction does not always come with names to show.
  const platformEligibilitySummary = (() => {
    if (restrictedPlatformIds.length === 0) return "All platforms are currently eligible.";
    if (selectedPlatformLabels.length > 0) return `Eligible: ${selectedPlatformLabels.join(", ")}`;
    return platformsLoading
      ? "Loading eligible platforms..."
      : "Eligible platform names unavailable.";
  })();
  // Local State
  const [localConfig, setLocalConfig] = useState<ImportConfig | null>(null);
  const [libraryBrowserOpen, setLibraryBrowserOpen] = useState(false);

  useEffect(() => {
    if (config) setLocalConfig(config);
  }, [config]);

  // Mutations
  const updateConfigMutation = useMutation({
    mutationFn: async (data: ImportConfig) => {
      // `importPlatformIds` is owned by the Platforms card. Sending it from here
      // would let a stale copy revert a change saved on that tab, so omit it and
      // let the route keep the stored value.
      const { importPlatformIds: _unused, ...rest } = data;
      await apiRequest("PATCH", "/api/imports/config", rest);
    },
    onSuccess: (_data, saved) => {
      // Switching post-processing on starts a scan of every enabled root folder.
      const scanStarted = saved.enablePostProcessing && !config?.enablePostProcessing;
      toast({
        title: "Settings Saved",
        description: scanStarted
          ? "Import configuration updated. Scanning your root folders for games now."
          : "Import configuration updated.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/imports/config"] });
      queryClient.invalidateQueries({ queryKey: ["/api/imports/hardlink/check"] });
      if (scanStarted) {
        queryClient.invalidateQueries({ queryKey: ["/api/library/scan/status"] });
        queryClient.invalidateQueries({ queryKey: ["/api/library/scan/unmatched"] });
      }
    },
    onError: () => {
      if (config) setLocalConfig(config);
      toast({
        title: "Save Failed",
        description: "Could not update import settings.",
        variant: "destructive",
      });
    },
  });

  if (configLoading) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-8 w-8 motion-safe:animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Tabs defaultValue="config" className="w-full">
        {/* Two-by-two grid on phones so all four sub-tabs stay visible instead of
            overflowing the screen; a single row from sm up. */}
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 sm:inline-flex sm:h-10 sm:w-auto sm:gap-0">
          <TabsTrigger value="config">General Config</TabsTrigger>
          <TabsTrigger value="paths">Path Mappings</TabsTrigger>
          <TabsTrigger value="security">Security & Scanning</TabsTrigger>
          <TabsTrigger value="help">Help</TabsTrigger>
        </TabsList>

        <TabsContent value="config" className="space-y-4">
          {localConfig && (
            <>
              <Card>
                <CardContent className="pt-6 space-y-0">
                  {/* Master switch — always interactive */}
                  <div className="flex items-center justify-between pb-6">
                    <div className="space-y-0.5">
                      <Label htmlFor="import-post-processing" className="text-sm font-medium">
                        Enable Post-Processing
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Master switch for the import engine.
                      </p>
                      {localConfig.enablePostProcessing && (
                        <p className="text-xs text-muted-foreground mt-1">
                          If your download client runs on a different machine or volume than
                          Questarr, configure{" "}
                          <span className="font-medium text-foreground">Path Mappings</span> so
                          Questarr can resolve the remote paths correctly.
                        </p>
                      )}
                    </div>
                    <Switch
                      id="import-post-processing"
                      checked={localConfig.enablePostProcessing}
                      onCheckedChange={(c) =>
                        setLocalConfig({ ...localConfig, enablePostProcessing: c })
                      }
                    />
                  </div>

                  <div
                    className={
                      localConfig.enablePostProcessing
                        ? undefined
                        : "opacity-50 pointer-events-none select-none"
                    }
                  >
                    <Separator className="mb-6" />

                    {/* ── Processing ── */}
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                      Processing
                    </p>
                    <div className="space-y-4 mb-6">
                      <SettingRow
                        id="import-auto-unpack"
                        label="Auto-Unpack Archives"
                        description="Automatically extract zip, rar, and 7z archives before importing."
                        checked={localConfig.autoUnpack}
                        onCheckedChange={(c) => setLocalConfig({ ...localConfig, autoUnpack: c })}
                      />
                      <SettingRow
                        id="import-overwrite"
                        label="Overwrite Existing Files"
                        description="Replace files already present at the destination."
                        checked={localConfig.overwriteExisting}
                        onCheckedChange={(c) =>
                          setLocalConfig({ ...localConfig, overwriteExisting: c })
                        }
                      />
                      <SettingRow
                        id="import-folder-single-files"
                        label="Folder for single-file releases"
                        description="Put a release that is one file in its own folder named like the game, as multi-file releases already are."
                        checked={localConfig.folderForSingleFiles ?? true}
                        onCheckedChange={(c) =>
                          setLocalConfig({ ...localConfig, folderForSingleFiles: c })
                        }
                      />
                      <SettingRow
                        id="import-addon-subfolders"
                        label="Updates and DLC in subfolders"
                        description="Put a release recognized as an update or DLC in update/ or dlc/ inside the game's folder instead of next to the base game. A pack that also contains the base game stays where it is."
                        checked={localConfig.addonSubfolders ?? false}
                        onCheckedChange={(c) =>
                          setLocalConfig({ ...localConfig, addonSubfolders: c })
                        }
                      />
                      <div className="space-y-1.5">
                        <Label htmlFor="upgradeReplaceMode">
                          Previous version after an upgrade
                        </Label>
                        <Select
                          value={localConfig.upgradeReplaceMode ?? "off"}
                          onValueChange={(value) =>
                            setLocalConfig({
                              ...localConfig,
                              upgradeReplaceMode: value as UpgradeReplaceMode,
                            })
                          }
                        >
                          <SelectTrigger id="upgradeReplaceMode" className="h-10 sm:h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="off">Keep it</SelectItem>
                            <SelectItem value="archive">Move it to .questarr-replaced</SelectItem>
                            <SelectItem value="delete">Delete it</SelectItem>
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">
                          {UPGRADE_REPLACE_HELP[localConfig.upgradeReplaceMode ?? "off"]}
                        </p>
                      </div>
                    </div>

                    <Separator className="mb-6" />

                    {/* ── Library ── */}
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                      Library
                    </p>
                    <div className="space-y-4 mb-6">
                      <div className="space-y-1.5">
                        <Label htmlFor="import-library-root">Library Root</Label>
                        <div className="flex gap-2">
                          <Input
                            id="import-library-root"
                            placeholder="/data/library"
                            value={localConfig.libraryRoot}
                            onChange={(e) =>
                              setLocalConfig({ ...localConfig, libraryRoot: e.target.value })
                            }
                            className="flex-1"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            onClick={() => setLibraryBrowserOpen(true)}
                            aria-label="Browse for library root folder"
                          >
                            <FolderOpen className="h-4 w-4" />
                          </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Where files are placed after import, in a platform folder:{" "}
                          <code>
                            {(localConfig.libraryRoot || "/data").replace(/\/+$/, "")}/PC/Game Name
                          </code>
                          . For RomM, switch on RomM platform folders below.
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="import-transfer-mode">Transfer Mode</Label>
                        <Select
                          value={localConfig.transferMode}
                          onValueChange={(value) =>
                            setLocalConfig({
                              ...localConfig,
                              transferMode: value as "move" | "copy" | "hardlink",
                            })
                          }
                        >
                          <SelectTrigger id="import-transfer-mode">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="hardlink">Hardlink</SelectItem>
                            <SelectItem value="copy">Copy</SelectItem>
                            <SelectItem value="move">Move</SelectItem>
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">
                          Hardlink keeps torrents seeding while importing.
                        </p>
                        {localConfig.transferMode === "hardlink" &&
                          hardlinkCapability?.generic.supportedForAll === true && (
                            <p className="text-xs text-emerald-500">Hardlink supported.</p>
                          )}
                        {localConfig.transferMode === "hardlink" &&
                          hardlinkCapability?.generic.supportedForAll === false && (
                            <p className="text-xs text-amber-500">
                              {localConfig.hardlinkOnly
                                ? "Hardlink not available on this setup — imports may fail."
                                : "Hardlink not available on this setup — will fall back to copy."}
                            </p>
                          )}
                        {localConfig.transferMode === "hardlink" && (
                          <div className="pt-2">
                            <SettingRow
                              id="import-hardlink-only"
                              label="Hardlink only"
                              description="Never copy. If a file cannot be hardlinked (for example when downloads and library are on different mounts), the import fails, the links it made are removed and the download stays where it is so you can fix the setup and retry."
                              checked={localConfig.hardlinkOnly ?? false}
                              onCheckedChange={(c) =>
                                setLocalConfig({ ...localConfig, hardlinkOnly: c })
                              }
                            />
                          </div>
                        )}
                        {localConfig.transferMode === "hardlink" &&
                          hardlinkCapability?.generic.supportedForAll === null && (
                            <p className="text-xs text-muted-foreground">
                              Hardlink check unavailable: configure at least one downloader path
                              first.
                            </p>
                          )}
                      </div>
                      <SettingRow
                        id="import-auto-delete"
                        label="Auto-delete source after import"
                        description="After a successful copy or move import, remove the download from the
                            client and delete source files."
                        checked={localConfig.autoDeleteAfterImport}
                        onCheckedChange={(c) =>
                          setLocalConfig({ ...localConfig, autoDeleteAfterImport: c })
                        }
                      />
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label htmlFor="sort-extras">Sort add-on files into subfolders</Label>
                          <p className="text-xs text-muted-foreground">
                            For directory imports, place detected DLC, updates, and extras in{" "}
                            <code>dlc/</code>, <code>update/</code>, and <code>extra/</code>{" "}
                            subfolders inside the game folder. Single-file imports keep their
                            existing layout.
                          </p>
                        </div>
                        <Switch
                          id="sort-extras"
                          checked={localConfig.sortExtras}
                          onCheckedChange={(checked) =>
                            setLocalConfig({ ...localConfig, sortExtras: checked })
                          }
                        />
                      </div>
                    </div>

                    <Separator className="mb-6" />

                    {/* ── Platform Filter ── */}
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                      Platform Filter
                    </p>
                    <div className="mb-6">
                      <p className="text-xs text-muted-foreground">
                        Imports are restricted to the platforms chosen under{" "}
                        <span className="font-medium text-foreground">Appearance → Platforms</span>.
                        Leave that list empty to make all platforms eligible.
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {platformEligibilitySummary}
                      </p>
                    </div>

                    <Separator className="mb-6" />

                    {/* ── Naming ── */}
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                      Naming
                    </p>
                    <NamingPatternEditor
                      value={localConfig.renamePattern}
                      onChange={(renamePattern) =>
                        setLocalConfig({ ...localConfig, renamePattern })
                      }
                    />
                  </div>
                </CardContent>
              </Card>

              <div className="flex justify-end">
                <Button
                  onClick={() => localConfig && updateConfigMutation.mutate(localConfig)}
                  disabled={
                    updateConfigMutation.isPending || !validatePattern(localConfig.renamePattern).ok
                  }
                >
                  {updateConfigMutation.isPending && (
                    <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />
                  )}
                  Save Changes
                </Button>
              </div>
            </>
          )}

          <RommSettings />

          <RetromSettings />

          <GaseousSettings />

          <GameVaultSettings />

          <LANCommanderSettings />

          <MediaServerSettings />
        </TabsContent>

        <TabsContent value="paths" className="space-y-4">
          <PathMappingSettings />
        </TabsContent>

        <TabsContent value="security" className="space-y-4">
          <SecurityScanSettings />
        </TabsContent>

        <TabsContent value="help" className="space-y-4">
          <Card>
            <CardContent className="pt-6 space-y-6 text-sm">
              {/* ── How it works ── */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  How the import pipeline works
                </p>
                <p className="text-muted-foreground mb-3">
                  When a download finishes, Questarr automatically runs through the following steps
                  — no manual action needed unless a step requires your input.
                </p>
                <ol className="space-y-2 text-muted-foreground">
                  {[
                    [
                      "Path translation",
                      "The path reported by your download client (e.g. /downloads/Game.zip) is translated to the path that Questarr can actually read on its host. Configure this in Path Mappings if Questarr and your download client run in separate containers or machines.",
                    ],
                    [
                      "Strategy selection",
                      "Questarr inspects the game's platform and routes the file to the configured library root.",
                    ],
                    [
                      "File transfer",
                      "The file is hardlinked, copied, moved, or symlinked to its destination using the Transfer Mode you configured.",
                    ],
                    [
                      "Game status update",
                      'The download is marked "imported" and the game is marked "owned" in your library.',
                    ],
                    [
                      "Manual review",
                      'If Questarr cannot determine the correct destination — for example, because the platform slug is unknown — the download is flagged as "manual review required". You can resolve it from the Downloads page.',
                    ],
                  ].map(([title, desc], i) => (
                    <li key={title} className="flex gap-3">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                        {i + 1}
                      </span>
                      <span>
                        <span className="font-medium text-foreground">{title} — </span>
                        {desc}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              <Separator />

              {/* ── Transfer modes ── */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  Transfer modes
                </p>
                <div className="space-y-3">
                  {[
                    {
                      icon: <Link className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />,
                      name: "Hardlink",
                      desc: "Creates a second directory entry pointing to the same file on disk. Zero extra space used, and your torrent client continues seeding normally. Requires the source and destination to be on the same physical volume (same drive or mount point).",
                      when: "Best choice when your download folder and library are on the same disk. Preferred for seedbox-style setups.",
                    },
                    {
                      icon: <Copy className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" />,
                      name: "Copy",
                      desc: "Duplicates the file to the destination. The original is kept intact so the torrent can continue seeding, but you use double the disk space.",
                      when: "Use when your library is on a different drive or network share than your download folder, and you still want to keep seeding.",
                    },
                    {
                      icon: <MoveRight className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />,
                      name: "Move",
                      desc: "Moves the file to the destination and removes it from the download folder. No extra space used, but the torrent will stop seeding.",
                      when: "Use when you do not care about seeding after import, or when disk space is tight.",
                    },
                    {
                      icon: <ArrowRight className="h-4 w-4 text-purple-500 shrink-0 mt-0.5" />,
                      name: "Symlink",
                      desc: "Creates a symbolic link at the destination pointing back to the original file in your download folder. The file is not duplicated or moved.",
                      when: "Use when you want your library to reflect downloads without copying files. The torrent keeps seeding.",
                    },
                  ].map(({ icon, name, desc, when }) => (
                    <div key={name} className="rounded-md border p-3 space-y-1">
                      <div className="flex items-start gap-2">
                        {icon}
                        <span className="font-medium text-foreground">{name}</span>
                      </div>
                      <p className="text-muted-foreground pl-6">{desc}</p>
                      <p className="text-xs text-muted-foreground pl-6">
                        <span className="font-medium text-foreground">When to use: </span>
                        {when}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <Separator />

              {/* ── General Config settings ── */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  General Config settings
                </p>
                <div className="space-y-3">
                  {[
                    {
                      name: "Enable Post-Processing",
                      desc: "Master switch. When off, downloads are marked completed without any file being moved or organised. Turn this off if you manage your own file organisation externally.",
                    },
                    {
                      name: "Auto-Unpack Archives",
                      desc: "When enabled, zip, rar, and 7z archives are extracted before the files are transferred to the library. The extracted folder is what gets imported, not the archive itself.",
                    },
                    {
                      name: "Library Root",
                      desc: String.raw`Destination folder for imported games. Example: /data/library or D:\Games.`,
                    },
                    {
                      name: "Transfer Mode",
                      desc: "How files are transferred to the library root. See Transfer Modes above. Hardlink is recommended when possible.",
                    },
                    {
                      name: "Platform Filter",
                      desc: "Limits imports to the platforms chosen under Settings → Appearance → Platforms. If no platforms are checked, all platforms are eligible.",
                    },
                    {
                      name: "Naming Pattern",
                      desc: "Controls the name of the game folder (or file, for single-file releases) after import. Tokens: {Title}, {TitleThe}, {Year}, {Platform}, {Version}, {Group}, {Source}, {IgdbId}, {SteamAppId}. Empty values and the brackets around them are dropped. Example: {Title} ({Year}).",
                    },
                  ].map(({ name, desc }) => (
                    <div key={name}>
                      <p className="font-medium text-foreground">{name}</p>
                      <p className="text-muted-foreground">{desc}</p>
                    </div>
                  ))}
                </div>
              </div>

              <Separator />

              {/* ── Path Mappings ── */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  Path Mappings
                </p>
                <p className="text-muted-foreground mb-2">
                  Path mappings translate paths between what your download client reports and what
                  Questarr can access on its own filesystem.
                </p>
                <div className="space-y-2">
                  <div>
                    <p className="font-medium text-foreground">When you need this</p>
                    <p className="text-muted-foreground">
                      If Questarr and your download client are in different Docker containers (or on
                      different machines), the same physical folder appears under different paths in
                      each. For example, the download client might report{" "}
                      <code className="text-xs bg-muted rounded px-1">/downloads/Game.iso</code>{" "}
                      while Questarr mounts that folder at{" "}
                      <code className="text-xs bg-muted rounded px-1">/data/torrents/Game.iso</code>
                      . Add a mapping with Remote path{" "}
                      <code className="text-xs bg-muted rounded px-1">/downloads</code> → Local path{" "}
                      <code className="text-xs bg-muted rounded px-1">/data/torrents</code>.
                    </p>
                  </div>
                  <div>
                    <p className="font-medium text-foreground">When you do not need this</p>
                    <p className="text-muted-foreground">
                      If everything runs on the same host (or in a single container with shared
                      mounts), paths are already consistent and no mapping is required.
                    </p>
                  </div>
                </div>
              </div>

              <Separator />

              {/* ── Common setups ── */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  Common setup examples
                </p>
                <div className="space-y-4">
                  {[
                    {
                      title: "All-in-one (single host)",
                      steps: [
                        "Enable Post-Processing.",
                        "Set Library Root to where you want games stored (e.g. /data/library).",
                        "Set Transfer Mode to Hardlink if the download folder is on the same volume, otherwise Copy.",
                        "Leave Path Mappings empty.",
                      ],
                    },
                    {
                      title: "Feeding RomM (or ES-DE, Playnite)",
                      steps: [
                        "Enable Post-Processing.",
                        "Set Library Root to the folder your frontend scans (for RomM, its roms folder).",
                        "Under RomM, switch on RomM platform folders: games go to <library root>/<platform>/, e.g. roms/snes or roms/win.",
                        "Optionally add your RomM URL and an API token: Questarr then asks RomM to rescan after each import and can mark games already in RomM as owned.",
                      ],
                    },
                    {
                      title: "Separate containers (Questarr + download client)",
                      steps: [
                        "Enable Post-Processing.",
                        "Set Library Root to the path Questarr uses to reach the library folder.",
                        "Add a Path Mapping so the download client's reported path is translated to a path Questarr can read.",
                        "Set Transfer Mode to Hardlink (if all volumes are on the same device) or Copy.",
                      ],
                    },
                  ].map(({ title, steps }) => (
                    <div key={title} className="rounded-md border p-3 space-y-2">
                      <p className="font-medium text-foreground flex items-center gap-1.5">
                        <Folder className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        {title}
                      </p>
                      <ol className="space-y-1 pl-1">
                        {steps.map((step, i) => (
                          <li key={step} className="flex gap-2 text-muted-foreground">
                            <span className="text-xs font-semibold text-primary mt-0.5 shrink-0">
                              {i + 1}.
                            </span>
                            {step}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {localConfig && (
        <FileBrowser
          open={libraryBrowserOpen}
          onOpenChange={setLibraryBrowserOpen}
          onSelect={(path) => {
            setLocalConfig({ ...localConfig, libraryRoot: path });
            setLibraryBrowserOpen(false);
          }}
          root="/"
          title="Select Library Root"
          initialPath={localConfig.libraryRoot || "/"}
        />
      )}
    </div>
  );
}

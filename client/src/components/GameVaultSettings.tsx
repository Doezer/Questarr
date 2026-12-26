import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SettingRow } from "@/components/ui/setting-row";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";

interface GameVaultSettingsView {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  filesFolder: string;
  placement: "hardlink" | "copy";
  syncAfterImport: boolean;
}

const EMPTY: GameVaultSettingsView = {
  enabled: false,
  url: "",
  username: "",
  password: "",
  filesFolder: "",
  placement: "hardlink",
  syncAfterImport: true,
};

async function errorMessage(error: unknown): Promise<string> {
  const message = error instanceof Error ? error.message : String(error);
  // apiRequest throws "<status>: <body>"; the body is JSON with an `error` field.
  const body = message.replace(/^\d+:\s*/, "");
  try {
    const parsed = JSON.parse(body) as { error?: string };
    return parsed.error ?? body;
  } catch {
    return body;
  }
}

export function GameVaultSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery<GameVaultSettingsView>({
    queryKey: ["/api/settings/gamevault"],
  });
  const [form, setForm] = useState<GameVaultSettingsView>(EMPTY);
  const [initialized, setInitialized] = useState(false);

  // Fill the form from the first successful load only: a refetch after a save must not replace
  // what the user has typed since.
  useEffect(() => {
    if (data && !initialized && (!isFetching || isError)) {
      setForm({ ...EMPTY, ...data });
      setInitialized(true);
    }
  }, [data, initialized, isFetching, isError]);

  const fail = (title: string) => async (error: unknown) =>
    toast({ title, description: await errorMessage(error), variant: "destructive" });

  const save = useMutation({
    mutationFn: async (values: GameVaultSettingsView) => {
      await apiRequest("POST", "/api/settings/gamevault", values);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/gamevault"] });
      toast({ title: "GameVault settings saved" });
    },
    onError: fail("Could not save GameVault settings"),
  });

  const test = useMutation({
    // Test what is on screen without saving it.
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/settings/gamevault/test", {
        url: form.url,
        username: form.username,
        password: form.password,
        filesFolder: form.filesFolder,
      });
      return (await res.json()) as { username: string; filesFolderOk: boolean | null };
    },
    onSuccess: (result) =>
      toast({
        title: "GameVault reachable",
        description:
          result.filesFolderOk === false
            ? `Signed in as ${result.username}, but Questarr cannot open the files folder.`
            : `Signed in as ${result.username}.`,
        ...(result.filesFolderOk === false ? { variant: "destructive" as const } : {}),
      }),
    onError: fail("GameVault connection failed"),
  });

  const reindex = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/gamevault/reindex");
    },
    onSuccess: () => toast({ title: "Reindex requested", description: "GameVault is indexing." }),
    onError: fail("GameVault reindex failed"),
  });

  if (isLoading) return null;
  if (isError && !initialized) {
    // Saving the empty fallback form would wipe the stored settings.
    return (
      <Card>
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive" role="alert">
            Could not load the GameVault settings.
          </p>
          <Button variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const insecure = /^http:\/\//i.test(form.url);
  const set = <K extends keyof GameVaultSettingsView>(key: K, value: GameVaultSettingsView[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  return (
    <Card>
      <CardContent className="pt-6 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            GameVault
          </p>
          <p className="text-xs text-muted-foreground">
            <a
              href="https://gamevau.lt"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              GameVault
            </a>{" "}
            serves one archive per game, named <code>Title (v1.2) (2011).zip</code>. After an
            import, Questarr links the game&apos;s archive into GameVault&apos;s files folder under
            that name and asks GameVault to reindex. Games imported as loose files (auto-unpack on)
            or as multi-part archives cannot be added, and are logged.
          </p>
        </div>

        <SettingRow
          id="gamevault-enabled"
          label="Add imports to GameVault"
          description={<>Use a dedicated administrator account.</>}
          checked={form.enabled}
          onCheckedChange={(value) => set("enabled", value)}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="gamevault-url">GameVault URL</Label>
            <Input
              id="gamevault-url"
              placeholder="http://gamevault:8080"
              value={form.url}
              onChange={(e) => set("url", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gamevault-username">Administrator username</Label>
            <Input
              id="gamevault-username"
              autoComplete="off"
              value={form.username}
              onChange={(e) => set("username", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gamevault-password">Password</Label>
            <Input
              id="gamevault-password"
              type="password"
              autoComplete="off"
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="gamevault-folder">Files folder</Label>
            <Input
              id="gamevault-folder"
              placeholder="/gamevault/files"
              value={form.filesFolder}
              onChange={(e) => set("filesFolder", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              GameVault&apos;s <code>/files</code> folder, as Questarr sees it.
            </p>
          </div>
        </div>
        {insecure && (
          <p className="text-xs text-amber-500" role="alert">
            This URL uses http://, so the password travels unencrypted. Prefer https:// unless
            GameVault is on a network you trust.
          </p>
        )}

        <SettingRow
          id="gamevault-hardlink"
          label="Hardlink instead of copying"
          description={
            <>
              Saves disk space when both folders are on the same volume; Questarr copies the file
              when a link is not possible. Turn off to always copy.
            </>
          }
          checked={form.placement === "hardlink"}
          onCheckedChange={(value) => set("placement", value ? "hardlink" : "copy")}
        />

        <SettingRow
          id="gamevault-sync"
          label="Add to GameVault after an import"
          description={<>A GameVault problem never fails or delays an import.</>}
          checked={form.syncAfterImport}
          onCheckedChange={(value) => set("syncAfterImport", value)}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save.mutate(form)} disabled={save.isPending || !initialized}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Save GameVault settings
          </Button>
          <Button
            variant="outline"
            onClick={() => test.mutate()}
            disabled={
              test.isPending || !form.url || !form.username || (!form.password && !data?.password)
            }
          >
            {test.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Test connection
          </Button>
          <Button
            variant="outline"
            onClick={() => reindex.mutate()}
            disabled={reindex.isPending || !data?.enabled || !data.url || !data.password}
          >
            {reindex.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Reindex now
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

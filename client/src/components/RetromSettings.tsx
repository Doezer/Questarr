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

interface RetromSettingsView {
  enabled: boolean;
  url: string;
  scanAfterImport: boolean;
  syncOwned: boolean;
}

const EMPTY: RetromSettingsView = {
  enabled: false,
  url: "",
  scanAfterImport: true,
  syncOwned: false,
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

export function RetromSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery<RetromSettingsView>({
    queryKey: ["/api/settings/retrom"],
  });
  const [form, setForm] = useState<RetromSettingsView>(EMPTY);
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
    mutationFn: async (values: RetromSettingsView) => {
      await apiRequest("POST", "/api/settings/retrom", values);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/retrom"] });
      toast({ title: "Retrom settings saved" });
    },
    onError: fail("Could not save Retrom settings"),
  });

  const test = useMutation({
    // Test what is on screen without saving it.
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/retrom/test", { url: form.url });
    },
    onSuccess: () => toast({ title: "Retrom reachable" }),
    onError: fail("Retrom connection failed"),
  });

  const scan = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/retrom/scan");
    },
    onSuccess: () =>
      toast({ title: "Library update requested", description: "Retrom is scanning." }),
    onError: fail("Retrom library update failed"),
  });

  const syncOwned = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/settings/retrom/sync-owned");
      return (await response.json()) as { reported: number; matched: number; marked: number };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      toast({
        title: result.marked > 0 ? `${result.marked} game(s) marked as owned` : "Nothing to mark",
        description: `Retrom lists ${result.reported} game(s) with an IGDB id; ${result.matched} are in your library.`,
      });
    },
    onError: fail("Retrom ownership sync failed"),
  });

  if (isLoading) return null;
  if (isError && !initialized) {
    // Saving the empty fallback form would wipe the stored settings.
    return (
      <Card>
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive" role="alert">
            Could not load the Retrom settings.
          </p>
          <Button variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const set = <K extends keyof RetromSettingsView>(key: K, value: RetromSettingsView[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  return (
    <Card>
      <CardContent className="pt-6 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            Retrom
          </p>
          <p className="text-xs text-muted-foreground">
            Add your Questarr library folder to{" "}
            <a
              href="https://github.com/JMBeresford/retrom"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              Retrom
            </a>{" "}
            as a content directory (one folder per platform), and Questarr asks Retrom to update its
            library once an import has finished.
          </p>
        </div>

        <SettingRow
          id="retrom-enabled"
          label="Connect to Retrom"
          description={<>Retrom has no login: only use this on a network you trust.</>}
          checked={form.enabled}
          onCheckedChange={(value) => set("enabled", value)}
        />

        <div className="space-y-1.5 sm:max-w-md">
          <Label htmlFor="retrom-url">Retrom URL</Label>
          <Input
            id="retrom-url"
            placeholder="http://retrom:5101"
            value={form.url}
            onChange={(e) => set("url", e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The address of Retrom&apos;s service port (5101 by default), not of its web client.
          </p>
        </div>

        <SettingRow
          id="retrom-scan"
          label="Update Retrom after an import"
          description={<>A Retrom outage never fails or delays an import.</>}
          checked={form.scanAfterImport}
          onCheckedChange={(value) => set("scanAfterImport", value)}
        />

        <SettingRow
          id="retrom-sync-owned"
          label="Mark games found in Retrom as owned"
          description={
            <>
              Every 6 hours, games in your wishlist that Retrom already has become owned (matched on
              IGDB id).
            </>
          }
          checked={form.syncOwned}
          onCheckedChange={(value) => set("syncOwned", value)}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save.mutate(form)} disabled={save.isPending || !initialized}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Save Retrom settings
          </Button>
          <Button
            variant="outline"
            onClick={() => test.mutate()}
            disabled={test.isPending || !form.url}
          >
            {test.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Test connection
          </Button>
          <Button
            variant="outline"
            onClick={() => scan.mutate()}
            disabled={scan.isPending || !data?.enabled || !data.url}
          >
            {scan.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Update library now
          </Button>
          <Button
            variant="outline"
            onClick={() => syncOwned.mutate()}
            disabled={syncOwned.isPending || !data?.enabled || !data.url}
          >
            {syncOwned.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Mark Retrom games as owned
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

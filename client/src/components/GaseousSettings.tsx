import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { sameUrl, useOwnershipSync } from "@/hooks/use-ownership-sync";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SettingRow } from "@/components/ui/setting-row";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";

interface GaseousSettingsView {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  libraryId: string;
  scanAfterImport: boolean;
  syncOwned: boolean;
}

interface GaseousLibrary {
  id: number;
  name: string;
}

const EMPTY: GaseousSettingsView = {
  enabled: false,
  url: "",
  username: "",
  password: "",
  libraryId: "",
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

const credentialKey = (values: Pick<GaseousSettingsView, "url" | "username" | "password">) =>
  JSON.stringify([values.url, values.username, values.password]);

export function GaseousSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery<GaseousSettingsView>({
    queryKey: ["/api/settings/gaseous"],
  });
  const [form, setForm] = useState<GaseousSettingsView>(EMPTY);
  const [tested, setTested] = useState<{ credentials: string; libraries: GaseousLibrary[] } | null>(
    null
  );

  const [initialized, setInitialized] = useState(false);
  // Set after a failed save until the stored library id and enabled state are back in the form.
  const [needsResync, setNeedsResync] = useState(false);
  // The server URL the stored settings had when the form last took them over: sent with every
  // save so the server can refuse one made from a page another save has since moved.
  const [loadedUrl, setLoadedUrl] = useState("");

  // Fill the form from the first settled load only: a refetch after a save must not replace what
  // the user has typed since.
  useEffect(() => {
    if (data && !initialized && (!isFetching || isError)) {
      setForm({ ...EMPTY, ...data });
      setLoadedUrl(data.url);
      setInitialized(true);
    }
  }, [data, initialized, isFetching, isError]);

  const fail = (title: string) => async (error: unknown) =>
    toast({ title, description: await errorMessage(error), variant: "destructive" });

  const save = useMutation({
    mutationFn: async (values: GaseousSettingsView) => {
      const res = await apiRequest("POST", "/api/settings/gaseous", { ...values, loadedUrl });
      // The server forgets the library id and switches the integration off when the URL
      // changed: take what it stored.
      return (await res.json()) as { libraryId?: string; enabled?: boolean };
    },
    onSuccess: ({ libraryId, enabled }, saved) => {
      setLoadedUrl(saved.url.trim());
      setForm((current) => ({
        ...current,
        ...(libraryId !== undefined ? { libraryId } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      }));
      queryClient.invalidateQueries({ queryKey: ["/api/settings/gaseous"] });
      toast({ title: "Gaseous settings saved" });
    },
    onError: async (error) => {
      // A failed save may still have committed (the answer can be lost). Take the stored library
      // id and enabled state back into the form, keep what the user typed, and block saving until
      // that worked: a retry from stale values could undo the server-move safeguard.
      setNeedsResync(true);
      await fail("Could not save Gaseous settings")(error);
      await resync();
    },
  });

  const resync = async () => {
    const result = await refetch();
    if (result.isSuccess && result.data) {
      const stored = result.data;
      setForm((current) => ({
        ...current,
        libraryId: stored.libraryId,
        enabled: stored.enabled,
      }));
      setLoadedUrl(stored.url);
      setNeedsResync(false);
    }
  };

  const test = useMutation({
    // Test what is on screen without saving it.
    mutationFn: async () => {
      const credentials = credentialKey(form);
      const res = await apiRequest("POST", "/api/settings/gaseous/test", {
        url: form.url,
        username: form.username,
        password: form.password,
      });
      const body = (await res.json()) as { libraries: GaseousLibrary[] };
      return { credentials, libraries: body.libraries };
    },
    onMutate: () => setTested(null),
    onSuccess: (result) => {
      setTested(result);
      toast({
        title: "Gaseous reachable",
        description: `Signed in. Gaseous has ${result.libraries.length} librar${
          result.libraries.length === 1 ? "y" : "ies"
        }.`,
      });
    },
    onError: fail("Gaseous connection failed"),
  });

  const scan = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/settings/gaseous/scan");
    },
    onSuccess: () => toast({ title: "Scan requested", description: "Gaseous is scanning." }),
    onError: fail("Gaseous scan failed"),
  });

  const sourceChanged =
    !!data?.url && (!sameUrl(form.url, data.url) || form.username.trim() !== data.username);
  const syncOwned = useOwnershipSync("Gaseous", "gaseous", fail);

  if (isLoading) return null;
  if (isError && !initialized) {
    // Saving the empty fallback form would wipe the stored settings.
    return (
      <Card>
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive" role="alert">
            Could not load the Gaseous settings.
          </p>
          <Button variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  // The library list only describes the server and account it was fetched for.
  const libraries = tested && tested.credentials === credentialKey(form) ? tested.libraries : null;
  const insecure = /^http:\/\//i.test(form.url);
  const set = <K extends keyof GaseousSettingsView>(key: K, value: GaseousSettingsView[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  return (
    <Card>
      <CardContent className="pt-6 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            Gaseous
          </p>
          <p className="text-xs text-muted-foreground">
            Add your Questarr library folder to{" "}
            <a
              href="https://github.com/gaseous-project/gaseous-server"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              Gaseous
            </a>{" "}
            as a library path, and Questarr asks it to scan once an import has finished. Gaseous has
            no API tokens, so use a dedicated administrator account without two-factor
            authentication.
          </p>
        </div>

        <SettingRow
          id="gaseous-enabled"
          label="Connect to Gaseous"
          description={<>Needed to trigger a scan after imports.</>}
          checked={form.enabled}
          onCheckedChange={(value) => set("enabled", value)}
          disabled={save.isPending || (needsResync && isFetching)}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="gaseous-url">Gaseous URL</Label>
            <Input
              id="gaseous-url"
              disabled={save.isPending}
              placeholder="http://gaseous:5198"
              value={form.url}
              onChange={(e) => set("url", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gaseous-username">Administrator email or username</Label>
            <Input
              id="gaseous-username"
              autoComplete="off"
              value={form.username}
              onChange={(e) => set("username", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gaseous-password">Password</Label>
            <Input
              id="gaseous-password"
              type="password"
              autoComplete="off"
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gaseous-library">Library id (optional)</Label>
            <Input
              id="gaseous-library"
              disabled={save.isPending || (needsResync && isFetching)}
              inputMode="numeric"
              placeholder="All libraries"
              value={form.libraryId}
              onChange={(e) => set("libraryId", e.target.value.replace(/\D/g, ""))}
            />
            <p className="text-xs text-muted-foreground">
              {libraries
                ? `Libraries: ${libraries.map((l) => `${l.id} ${l.name}`).join(", ") || "none"}.`
                : "Leave empty to scan every library. Test the connection to list the ids."}
            </p>
          </div>
        </div>
        {insecure && (
          <p className="text-xs text-amber-500" role="alert">
            This URL uses http://, so the password travels unencrypted. Prefer https:// unless
            Gaseous is on a network you trust.
          </p>
        )}

        <SettingRow
          id="gaseous-scan"
          label="Scan Gaseous after an import"
          description={<>A Gaseous outage never fails or delays an import.</>}
          checked={form.scanAfterImport}
          onCheckedChange={(value) => set("scanAfterImport", value)}
        />

        <SettingRow
          id="gaseous-sync-owned"
          label="Mark games found in Gaseous as owned"
          description={
            <>
              Every 6 hours, games in your wishlist that Gaseous already has become owned (matched
              on IGDB id). Nothing is created, and playing, shelved or completed games are left
              alone.
            </>
          }
          checked={form.syncOwned}
          onCheckedChange={(value) => set("syncOwned", value)}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => save.mutate(form)}
            disabled={save.isPending || !initialized || needsResync}
          >
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Save Gaseous settings
          </Button>
          {needsResync && (
            <Button variant="outline" onClick={() => void resync()} disabled={isFetching}>
              Reload stored settings
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => test.mutate()}
            disabled={test.isPending || !form.url || !form.username || !form.password}
          >
            {test.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Test connection
          </Button>
          <Button
            variant="outline"
            onClick={() => scan.mutate()}
            disabled={
              scan.isPending ||
              isFetching ||
              needsResync ||
              !data?.enabled ||
              data.enabled !== form.enabled ||
              !data.url ||
              !data.password
            }
          >
            {scan.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Scan now
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              syncOwned.mutate({ url: data?.url ?? "", username: data?.username ?? "" })
            }
            disabled={
              syncOwned.isPending ||
              isFetching ||
              needsResync ||
              !data?.enabled ||
              data.enabled !== form.enabled ||
              !data.url ||
              !data.password ||
              !sameUrl(form.url, data.url) ||
              form.username.trim() !== data.username
            }
          >
            {syncOwned.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Mark Gaseous games as owned
          </Button>
        </div>
        {sourceChanged && (
          <p className="text-sm text-muted-foreground" role="status">
            Save your changes before marking games as owned: the button uses the saved settings.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

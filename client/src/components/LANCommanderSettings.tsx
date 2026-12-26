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

interface LANCommanderSettingsView {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  uploadAfterImport: boolean;
}

const EMPTY: LANCommanderSettingsView = {
  enabled: false,
  url: "",
  username: "",
  password: "",
  uploadAfterImport: true,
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

export function LANCommanderSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery<LANCommanderSettingsView>({
    queryKey: ["/api/settings/lancommander"],
  });
  const [form, setForm] = useState<LANCommanderSettingsView>(EMPTY);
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
    mutationFn: async (values: LANCommanderSettingsView) => {
      await apiRequest("POST", "/api/settings/lancommander", values);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/lancommander"] });
      toast({ title: "LANCommander settings saved" });
    },
    onError: fail("Could not save LANCommander settings"),
  });

  const test = useMutation({
    // Test what is on screen without saving it.
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/settings/lancommander/test", {
        url: form.url,
        username: form.username,
        password: form.password,
      });
      return (await res.json()) as { games: number };
    },
    onSuccess: (result) =>
      toast({
        title: "LANCommander reachable",
        description: `Signed in. LANCommander has ${result.games} game${result.games === 1 ? "" : "s"}.`,
      }),
    onError: fail("LANCommander connection failed"),
  });

  if (isLoading) return null;
  if (isError && !initialized) {
    // Saving the empty fallback form would wipe the stored settings.
    return (
      <Card>
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive" role="alert">
            Could not load the LANCommander settings.
          </p>
          <Button variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const insecure = /^http:\/\//i.test(form.url);
  const set = <K extends keyof LANCommanderSettingsView>(
    key: K,
    value: LANCommanderSettingsView[K]
  ) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <Card>
      <CardContent className="pt-6 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            LANCommander
          </p>
          <p className="text-xs text-muted-foreground">
            <a
              href="https://lancommander.app"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              LANCommander
            </a>{" "}
            hosts one zip archive per game version. After an import, Questarr uploads the
            game&apos;s <code>.zip</code> to the LANCommander game with the same title. LANCommander
            cannot create games through its API, so the game must already exist there. Imports that
            are not a single zip (auto-unpack on, other formats, multi-part) are logged and skipped.
          </p>
        </div>

        <SettingRow
          id="lancommander-enabled"
          label="Upload imports to LANCommander"
          description={<>Use a dedicated administrator account.</>}
          checked={form.enabled}
          onCheckedChange={(value) => set("enabled", value)}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="lancommander-url">LANCommander URL</Label>
            <Input
              id="lancommander-url"
              placeholder="http://lancommander:8080"
              value={form.url}
              onChange={(e) => set("url", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lancommander-username">Administrator username</Label>
            <Input
              id="lancommander-username"
              autoComplete="off"
              value={form.username}
              onChange={(e) => set("username", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lancommander-password">Password</Label>
            <Input
              id="lancommander-password"
              type="password"
              autoComplete="off"
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
          </div>
        </div>
        {insecure && (
          <p className="text-xs text-amber-500" role="alert">
            This URL uses http://, so the password travels unencrypted. Prefer https:// unless
            LANCommander is on a network you trust.
          </p>
        )}

        <SettingRow
          id="lancommander-upload"
          label="Upload to LANCommander after an import"
          description={<>A LANCommander problem never fails or delays an import.</>}
          checked={form.uploadAfterImport}
          onCheckedChange={(value) => set("uploadAfterImport", value)}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save.mutate(form)} disabled={save.isPending || !initialized}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Save LANCommander settings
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
        </div>
      </CardContent>
    </Card>
  );
}

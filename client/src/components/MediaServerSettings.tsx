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
import { Textarea } from "@/components/ui/textarea";

type Kind = "plex" | "jellyfin";

interface MediaServerView {
  enabled: boolean;
  url: string;
  secret: string;
  libraries: string[];
  status?: { url?: string; at: string | null; ok: boolean; error: string | null };
}

const SECRET_PLACEHOLDER = "********";

const EMPTY: MediaServerView = { enabled: false, url: "", secret: "", libraries: [] };

const COPY: Record<Kind, { name: string; secret: string; urlHint: string }> = {
  plex: { name: "Plex", secret: "Plex token", urlHint: "http://plex:32400" },
  jellyfin: { name: "Jellyfin", secret: "API key", urlHint: "http://jellyfin:8096" },
};

async function errorMessage(error: unknown): Promise<string> {
  const message = error instanceof Error ? error.message : String(error);
  const body = message.replace(/^\d+:\s*/, "");
  try {
    return (JSON.parse(body) as { error?: string }).error ?? body;
  } catch {
    return body;
  }
}

function MediaServerCard({ kind }: Readonly<{ kind: Kind }>) {
  const copy = COPY[kind];
  const path = `/api/settings/media-servers/${kind}`;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery<MediaServerView>({
    queryKey: [path],
    // The rescan result is written by a background task, so keep it fresh while the page is open.
    // The form is filled once, so a refetch never replaces what was typed.
    refetchInterval: 15_000,
  });
  const [form, setForm] = useState<MediaServerView>(EMPTY);
  // The libraries are edited as one comma-separated line.
  const [libraryText, setLibraryText] = useState("");
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (data && !initialized && (!isFetching || isError)) {
      setForm({ ...EMPTY, ...data });
      setLibraryText((data.libraries ?? []).join("\n"));
      setInitialized(true);
    }
  }, [data, initialized, isFetching, isError]);

  const payload = () => ({
    enabled: form.enabled,
    url: form.url,
    secret: form.secret,
    libraries: libraryText.split("\n"),
  });
  const fail = (title: string) => async (error: unknown) =>
    toast({ title, description: await errorMessage(error), variant: "destructive" });

  const save = useMutation({
    mutationFn: async () => {
      const sent = payload();
      await apiRequest("POST", path, sent);
      return sent;
    },
    onSuccess: (sent) => {
      // The saved credential is not kept in the form: a later Test against another address must
      // ask for it again. Edits made while the save was pending are left alone.
      setForm((current) =>
        current.secret === sent.secret ? { ...current, secret: SECRET_PLACEHOLDER } : current
      );
      queryClient.invalidateQueries({ queryKey: [path] });
      toast({ title: `${copy.name} settings saved` });
    },
    onError: fail(`Could not save ${copy.name} settings`),
  });

  const test = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${path}/test`, payload());
      return (await res.json()) as { libraries: string[] };
    },
    onSuccess: ({ libraries }) =>
      toast({
        title: `${copy.name} reachable`,
        description: libraries.length ? `Libraries: ${libraries.join(", ")}` : "No libraries yet.",
      }),
    onError: fail(`${copy.name} connection failed`),
  });

  if (isLoading) return null;
  if (isError && !initialized) {
    return (
      <Card>
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive" role="alert">
            Could not load the {copy.name} settings.
          </p>
          <Button variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const savedStatus = data?.status;
  // Only a result recorded for the address now shown means anything for this form.
  const status =
    savedStatus?.url === undefined || savedStatus.url === form.url.trim().replace(/\/+$/, "")
      ? savedStatus
      : undefined;
  const insecure = /^http:\/\//i.test(form.url);
  return (
    <Card>
      <CardContent className="pt-6 space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            {copy.name}
          </p>
          <p className="text-xs text-muted-foreground">
            When an import brings a soundtrack into your library, Questarr asks {copy.name} to
            rescan, so the album appears without a manual scan.
          </p>
        </div>

        <SettingRow
          id={`${kind}-enabled`}
          label={`Rescan ${copy.name} after a soundtrack import`}
          description={<>A {copy.name} outage never fails or delays an import.</>}
          checked={form.enabled}
          onCheckedChange={(value) => setForm((f) => ({ ...f, enabled: value }))}
        />

        <div className="grid gap-4 sm:max-w-md">
          <div className="space-y-1.5">
            <Label htmlFor={`${kind}-url`}>{copy.name} URL</Label>
            <Input
              id={`${kind}-url`}
              placeholder={copy.urlHint}
              value={form.url}
              onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${kind}-secret`}>{copy.secret}</Label>
            <Input
              id={`${kind}-secret`}
              type="password"
              autoComplete="off"
              value={form.secret}
              onChange={(e) => setForm((f) => ({ ...f, secret: e.target.value }))}
            />
            <p className="text-xs text-muted-foreground">
              {kind === "plex"
                ? "Your Plex token (X-Plex-Token)."
                : "Create one in the Jellyfin dashboard under API Keys."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${kind}-libraries`}>Libraries (optional)</Label>
            <Textarea
              id={`${kind}-libraries`}
              rows={3}
              placeholder={"Music\nGame soundtracks"}
              value={libraryText}
              onChange={(e) => setLibraryText(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              One library name per line. Empty rescans every library.
            </p>
          </div>
        </div>

        {insecure && (
          <p className="text-xs text-amber-500" role="alert">
            This address uses http, so the {copy.secret} travels unencrypted. Only do this on a
            network you trust.
          </p>
        )}

        {status?.at && (
          <p
            className={`text-xs ${status.ok ? "text-muted-foreground" : "text-destructive"}`}
            role="status"
          >
            Last rescan {new Date(status.at).toLocaleString()}:{" "}
            {status.ok ? "rescan request sent" : `failed (${status.error ?? "unknown error"})`}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save.mutate()} disabled={save.isPending || !initialized}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Save {copy.name} settings
          </Button>
          <Button
            variant="outline"
            onClick={() => test.mutate()}
            disabled={test.isPending || !form.url || !form.secret}
          >
            {test.isPending && <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" />}
            Test connection
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function MediaServerSettings() {
  return (
    <>
      <MediaServerCard kind="plex" />
      <MediaServerCard kind="jellyfin" />
    </>
  );
}

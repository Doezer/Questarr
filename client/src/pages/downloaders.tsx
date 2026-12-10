import { useMemo, useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiFetch, queryClient } from "@/lib/queryClient";
import { asZodType, cn, compareEnabledPriorityName } from "@/lib/utils";
import { Plus, Edit, Trash2, Check, X, Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { RequiredFormLabel } from "@/components/ui/required-form-label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useForm, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertDownloaderSchema, type Downloader, type InsertDownloader } from "@shared/schema";
import {
  getTorBoxFetchMode,
  getTorBoxOptions,
  isUsenetDownloaderType,
  type TorBoxSeedMode,
} from "@shared/downloader-types";
import { parseJsonObject } from "@shared/json-object-utils";
import { useToast } from "@/hooks/use-toast";
import { getDownloadTypeColor } from "@/lib/downloads-utils";
import PageHeader from "@/components/PageHeader";
import HosterCapsEditor from "@/components/HosterCapsEditor";

const REAL_DEBRID_API_URL = "https://api.real-debrid.com";
const TORBOX_API_URL = "https://api.torbox.app";
const ALLDEBRID_API_URL = "https://api.alldebrid.com";

/** Cloud services have one fixed endpoint: no host or port to enter. */
function getFixedEndpoint(type: string): string | undefined {
  if (type === "realdebrid") return REAL_DEBRID_API_URL;
  if (type === "torbox") return TORBOX_API_URL;
  if (type === "alldebrid") return ALLDEBRID_API_URL;
  return undefined;
}
/** What the server echoes back instead of a stored password; sending it means "unchanged". */
const SAVED_PASSWORD_PLACEHOLDER = "********";

const downloaderTypes = [
  { value: "transmission", label: "Transmission", protocol: "torrent" },
  { value: "rtorrent", label: "rTorrent", protocol: "torrent" },
  { value: "qbittorrent", label: "qBittorrent", protocol: "torrent" },
  { value: "synology", label: "Synology Download Station", protocol: "torrent" },
  { value: "deluge", label: "Deluge", protocol: "torrent" },
  { value: "realdebrid", label: "Real-Debrid", protocol: "torrent" },
  { value: "torbox", label: "TorBox", protocol: "torrent" },
  { value: "alldebrid", label: "AllDebrid (file-hoster links)", protocol: "torrent" },
  { value: "sabnzbd", label: "SABnzbd", protocol: "usenet" },
  { value: "nzbget", label: "NZBGet", protocol: "usenet" },
] as const;

/** The `hosterCaps` of a downloader's settings JSON as host -> gigabytes per day. */
function parseHosterCaps(settingsJson: string | null | undefined): Record<string, number> {
  const raw = parseJsonObject(settingsJson).hosterCaps;
  const caps: Record<string, number> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [host, gigabytes] of Object.entries(raw)) {
      if (typeof gigabytes === "number" && gigabytes > 0) caps[host] = gigabytes;
    }
  }
  return caps;
}

function isUsenetDownloader(type: string): boolean {
  return isUsenetDownloaderType(type);
}

function getDefaultDownloaderPort(type: string, useSsl: boolean): number | undefined {
  switch (type) {
    case "qbittorrent":
      return 8080;
    case "transmission":
      return 9091;
    case "sabnzbd":
      return 8080;
    case "nzbget":
      return 6789;
    case "synology":
      return useSsl ? 5001 : 5000;
    case "deluge":
      return 8112;
    default:
      return undefined;
  }
}

function getDownloaderPortPlaceholder(type: string, useSsl: boolean): string {
  const defaultPort = getDefaultDownloaderPort(type, useSsl);
  return defaultPort ? String(defaultPort) : "80 or 443";
}

function parseIntegerInput(value: string): number | undefined {
  if (value.trim() === "") {
    return undefined;
  }

  const parsedValue = Number.parseInt(value, 10);
  return Number.isNaN(parsedValue) ? undefined : parsedValue;
}

/**
 * Parses a priority input and uses a fallback when the value is invalid or empty.
 *
 * @param value - The priority input to parse
 * @param fallback - The value to use when parsing fails
 * @returns The parsed integer or the fallback value
 */
function parsePriorityInput(value: string, fallback: number): number {
  const parsedValue = parseIntegerInput(value);
  return parsedValue ?? fallback;
}

// SABnzbd's default archive password lives in the free-form per-type `settings`
// JSON blob, alongside qBittorrent's `initialState`. Kept as pure functions so
/**
 * Reads the archive password from serialized downloader settings.
 *
 * @param settingsJson - The serialized settings object.
 * @returns The archive password, or an empty string when none is configured.
 */

export function getArchivePasswordFromSettings(settingsJson: string | undefined | null): string {
  const settings = parseJsonObject(settingsJson);
  return typeof settings.archivePassword === "string" ? settings.archivePassword : "";
}

/**
 * Updates the archive password in serialized downloader settings.
 *
 * @param settingsJson - The serialized settings to update.
 * @param password - The archive password to store; an empty value removes it.
 * @returns The updated settings serialized as JSON.
 */
export function setArchivePasswordInSettings(
  settingsJson: string | undefined | null,
  password: string
): string {
  const settings = parseJsonObject(settingsJson);
  if (password) {
    settings.archivePassword = password;
  } else {
    delete settings.archivePassword;
  }
  return JSON.stringify(settings);
}

interface ArchivePasswordFieldProps {
  readonly form: UseFormReturn<InsertDownloader>;
}

/**
 * Renders an optional archive-password field for a downloader form.
 *
 * @param form - The downloader form whose serialized settings contain the archive password
 * @returns The archive-password form field and its explanatory description
 */
export function ArchivePasswordField({ form }: ArchivePasswordFieldProps) {
  return (
    <FormItem>
      <FormLabel>Default Archive Password (Optional)</FormLabel>
      <FormControl>
        <Input
          type="password"
          placeholder="e.g. 404"
          value={getArchivePasswordFromSettings(form.watch("settings"))}
          onChange={(e) => {
            form.setValue(
              "settings",
              setArchivePasswordInSettings(form.getValues("settings"), e.target.value)
            );
          }}
          data-testid="input-downloader-archive-password"
        />
      </FormControl>
      <FormDescription className="text-xs">
        Applied automatically to every download sent to this client. Some indexers (e.g. G4U) ship
        releases as password-protected archives — SABnzbd and NZBGet will use this to unpack them.
        You can still override it per-download in the search dialog.
      </FormDescription>
    </FormItem>
  );
}

/**
 * Provides an editable priority control constrained to values from 1 through 100.
 *
 * @param id - Identifier of the downloader whose priority is being edited
 * @param priority - Current downloader priority
 * @param onSave - Callback invoked when the priority changes
 */
function PriorityControl({
  id,
  priority,
  onSave,
}: {
  id: string;
  priority: number;
  onSave: (id: string, priority: number) => void;
}) {
  const [value, setValue] = useState(priority);

  useEffect(() => {
    setValue(priority);
  }, [priority]);

  const save = (next: number) => {
    const clamped = Math.max(1, Math.min(100, next));
    if (clamped !== priority) onSave(id, clamped);
    setValue(clamped);
  };

  return (
    <div className="flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold">
      <span className="text-muted-foreground">Priority</span>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground w-3.5 text-center leading-none"
        onClick={() => save(value - 1)}
        aria-label="Decrease priority"
      >
        −
      </button>
      <input
        type="number"
        min={1}
        max={100}
        value={value}
        onChange={(e) => setValue(parsePriorityInput(e.target.value, 1))}
        onBlur={(e) => save(parsePriorityInput(e.target.value, 1))}
        onKeyDown={(e) => e.key === "Enter" && save(value)}
        className="w-7 bg-transparent text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        aria-label="Priority value"
      />
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground w-3.5 text-center leading-none"
        onClick={() => save(value + 1)}
        aria-label="Increase priority"
      >
        +
      </button>
    </div>
  );
}

interface RealDebridFlow {
  flowId: string;
  userCode: string;
  verificationUrl: string;
  directVerificationUrl?: string;
  interval: number;
  expiresIn: number;
}

/**
 * Connects a Real-Debrid downloader through the OAuth device flow. The tokens are stored by the
 * server; the browser only ever sees the one-time code to approve on real-debrid.com.
 */
function RealDebridConnect({
  downloaderId,
  connected,
}: {
  downloaderId: string | null;
  connected: boolean;
}) {
  const { toast } = useToast();
  const [flow, setFlow] = useState<RealDebridFlow | null>(null);
  const [starting, setStarting] = useState(false);
  const [isConnected, setIsConnected] = useState(connected);

  useEffect(() => {
    setIsConnected(connected);
  }, [connected, downloaderId]);

  useEffect(() => {
    if (!flow || !downloaderId) return;
    const timer = setInterval(
      async () => {
        try {
          const response = await apiFetch(`/api/downloaders/${downloaderId}/realdebrid/auth/poll`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ flowId: flow.flowId }),
          });
          if (!response.ok) throw new Error("poll failed");
          const result = (await response.json()) as { status: string };
          if (result.status === "authorized") {
            setFlow(null);
            setIsConnected(true);
            queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
            toast({ title: "Real-Debrid connected" });
          } else if (result.status === "expired") {
            setFlow(null);
            toast({ title: "The code expired, try again", variant: "destructive" });
          }
        } catch {
          setFlow(null);
          toast({ title: "Could not check the Real-Debrid authorization", variant: "destructive" });
        }
      },
      Math.max(flow.interval, 3) * 1000
    );
    return () => clearInterval(timer);
  }, [flow, downloaderId, toast]);

  const start = async () => {
    if (!downloaderId) return;
    setStarting(true);
    try {
      const response = await apiFetch(`/api/downloaders/${downloaderId}/realdebrid/auth/start`, {
        method: "POST",
      });
      if (!response.ok) throw new Error("start failed");
      setFlow((await response.json()) as RealDebridFlow);
    } catch {
      toast({ title: "Could not reach Real-Debrid", variant: "destructive" });
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border p-3" data-testid="realdebrid-connect">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Real-Debrid account</h3>
        <Badge variant={isConnected ? "default" : "outline"}>
          {isConnected ? "Connected" : "Not connected"}
        </Badge>
      </div>
      {!downloaderId ? (
        <p className="text-xs text-muted-foreground">
          Save the downloader first, then edit it to connect your Real-Debrid account.
        </p>
      ) : flow ? (
        <div className="space-y-2 text-sm" aria-live="polite">
          <p>
            Open{" "}
            <a
              href={flow.directVerificationUrl ?? flow.verificationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              {flow.verificationUrl}
            </a>{" "}
            and enter this code:
          </p>
          <p className="text-2xl font-mono font-bold tracking-widest" data-testid="realdebrid-code">
            {flow.userCode}
          </p>
          <p className="text-xs text-muted-foreground">Waiting for your approval…</p>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          onClick={start}
          disabled={starting}
          data-testid="button-realdebrid-connect"
        >
          {isConnected ? "Reconnect" : "Connect Real-Debrid"}
        </Button>
      )}
    </div>
  );
}

/**
 * Manages configured downloader clients, including creation, editing, deletion, status changes, priority updates, and connection testing.
 */
export default function DownloadersPage() {
  const { toast } = useToast();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingDownloader, setEditingDownloader] = useState<Downloader | null>(null);
  const [testingDownloaderId, setTestingDownloaderId] = useState<string | null>(null);

  const { data: downloaders = [], isLoading } = useQuery<Downloader[]>({
    queryKey: ["/api/downloaders"],
  });

  const sortedActiveDownloaders = useMemo(() => {
    return [...downloaders].sort(compareEnabledPriorityName);
  }, [downloaders]);

  const addMutation = useMutation({
    mutationFn: async (data: InsertDownloader) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch("/api/downloaders", {
        method: "POST",
        headers,
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error("Failed to add downloader");
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
      setIsDialogOpen(false);
      setEditingDownloader(null);
      toast({ title: "Downloader added successfully" });
    },
    onError: () => {
      toast({ title: "Failed to add downloader", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<InsertDownloader> }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/downloaders/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error("Failed to update downloader");
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
      setIsDialogOpen(false);
      setEditingDownloader(null);
      toast({ title: "Downloader updated successfully" });
    },
    onError: () => {
      toast({ title: "Failed to update downloader", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiFetch(`/api/downloaders/${id}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("Failed to delete downloader");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
      toast({ title: "Downloader deleted successfully" });
    },
    onError: () => {
      toast({ title: "Failed to delete downloader", variant: "destructive" });
    },
  });

  const toggleEnabledMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/downloaders/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled }),
      });
      if (!response.ok) throw new Error("Failed to toggle downloader");
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
    },
  });

  const updatePriorityMutation = useMutation({
    mutationFn: async ({ id, priority }: { id: string; priority: number }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/downloaders/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ priority }),
      });
      if (!response.ok) throw new Error("Failed to update priority");
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/downloaders"] });
    },
  });

  const testConnectionMutation = useMutation({
    mutationFn: async (data: { id?: string; formData?: InsertDownloader }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (data.id) {
        // Test existing downloader by ID
        const response = await apiFetch(`/api/downloaders/${data.id}/test`, {
          method: "POST",
          headers,
        });
        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Failed to test downloader connection");
        }
        return response.json() as Promise<{ success: boolean; message: string }>;
      } else if (data.formData) {
        // Test with form data (new downloader)
        const response = await apiFetch(`/api/downloaders/test`, {
          method: "POST",
          headers,
          body: JSON.stringify(data.formData),
        });
        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Failed to test downloader connection");
        }
        return response.json() as Promise<{ success: boolean; message: string }>;
      } else {
        throw new Error("Either id or formData must be provided");
      }
    },
    onMutate: (data) => {
      setTestingDownloaderId(data.id || "new");
    },
    onSuccess: (data) => {
      if (data.success) {
        toast({ title: "Connection successful", description: data.message });
      } else {
        toast({ title: "Connection failed", description: data.message, variant: "destructive" });
      }
    },
    onError: (error) => {
      toast({
        title: "Test failed",
        description: error instanceof Error ? error.message : "Unknown error",
        variant: "destructive",
      });
    },
    onSettled: () => {
      setTestingDownloaderId(null);
    },
  });

  const form = useForm<InsertDownloader>({
    resolver: zodResolver(asZodType<InsertDownloader>(insertDownloaderSchema)),
    defaultValues: {
      name: "",
      type: "transmission",
      url: "",
      port: undefined,
      useSsl: false,
      urlPath: "",
      username: "",
      password: "",
      enabled: true,
      priority: 1,
      downloadPath: "",
      category: "games",
      addStopped: false,
      removeCompleted: false,
      postImportCategory: "",
      settings: "",
      allowSelfSignedCertificate: false,
      allowInsecureLan: false,
    },
  });

  const isRealDebrid = form.watch("type") === "realdebrid";
  const isTorBox = form.watch("type") === "torbox";
  const isAllDebrid = form.watch("type") === "alldebrid";
  const isCloud = isRealDebrid || isTorBox || isAllDebrid;
  const cloudName = isTorBox ? "TorBox" : isAllDebrid ? "AllDebrid" : "Real-Debrid";
  const settingsValue = form.watch("settings");
  const torBoxOptions = getTorBoxOptions(settingsValue);
  const setSetting = (key: string, value: unknown) =>
    form.setValue(
      "settings",
      JSON.stringify({ ...parseJsonObject(form.getValues("settings")), [key]: value })
    );
  const setTorBoxSetting = setSetting;
  const hosterCapsValue = parseHosterCaps(settingsValue);
  const torBoxLinkOnly = isTorBox && getTorBoxFetchMode(settingsValue) === "linkOnly";

  const onSubmit = (data: InsertDownloader) => {
    if (editingDownloader) {
      // The form never holds the OAuth tokens: an empty password must not wipe the ones
      // stored by Connect (a connection made after the dialog opened included).
      const update: Partial<InsertDownloader> = { ...data };
      if (isRealDebrid) {
        if (editingDownloader.type === "realdebrid") {
          if (!update.password) delete update.password;
        } else if (!update.password || update.password === SAVED_PASSWORD_PLACEHOLDER) {
          // Converting from another client: never let its old password become the token.
          update.password = "";
        }
      }
      const keyService = isTorBox ? "torbox" : isAllDebrid ? "alldebrid" : null;
      if (
        keyService &&
        editingDownloader.type !== keyService &&
        (!update.password || update.password === SAVED_PASSWORD_PLACEHOLDER)
      ) {
        // Converting from another client: its old password must never become the API key (it
        // would be sent to the service). Ask for a real key instead of saving.
        form.setError("password", {
          type: "required",
          message: `An API key is required for ${cloudName}`,
        });
        return;
      }
      updateMutation.mutate({ id: editingDownloader.id, data: update });
    } else {
      addMutation.mutate(data);
    }
  };

  const handleEdit = (downloader: Downloader) => {
    setEditingDownloader(downloader);
    form.reset({
      name: downloader.name,
      type: downloader.type,
      url: downloader.url,
      port: downloader.port ?? undefined,
      useSsl: downloader.useSsl ?? false,
      urlPath: downloader.urlPath ?? "",
      username: downloader.username ?? "",
      password: downloader.password ?? "",
      enabled: downloader.enabled,
      priority: downloader.priority,
      downloadPath: downloader.downloadPath ?? "",
      category: downloader.category ?? "games",
      addStopped: downloader.addStopped ?? false,
      removeCompleted: downloader.removeCompleted ?? false,
      postImportCategory: downloader.postImportCategory ?? "",
      settings: downloader.settings ?? "",
      allowSelfSignedCertificate: downloader.allowSelfSignedCertificate ?? false,
      allowInsecureLan: downloader.allowInsecureLan ?? false,
    });
    setIsDialogOpen(true);
  };

  const handleAdd = () => {
    setEditingDownloader(null);
    form.reset({
      name: "",
      type: "transmission",
      url: "",
      port: undefined,
      useSsl: false,
      urlPath: "",
      username: "",
      password: "",
      enabled: true,
      priority: 1,
      downloadPath: "",
      category: "games",
      addStopped: false,
      removeCompleted: false,
      postImportCategory: "",
      settings: "",
      allowSelfSignedCertificate: false,
      allowInsecureLan: false,
    });
    setIsDialogOpen(true);
  };

  if (isLoading) {
    return (
      <div className="h-full overflow-auto p-4 md:p-6">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <Skeleton className="h-7 w-40" />
            <Skeleton className="h-4 w-72" />
          </div>
          <Skeleton className="h-10 sm:h-9 sm:w-36" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="mb-4 rounded-lg border bg-card p-4 md:p-6">
            <div className="flex justify-between items-start gap-3">
              <div className="space-y-2 flex-1">
                <Skeleton className="h-5 w-32" />
                <div className="flex flex-wrap gap-2">
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-5 w-20" />
                  <Skeleton className="h-5 w-16" />
                  <Skeleton className="h-5 w-20" />
                </div>
              </div>
              <div className="flex gap-1.5">
                <Skeleton className="h-11 w-11 md:h-9 md:w-9" />
                <Skeleton className="h-11 w-11 md:h-9 md:w-9" />
                <Skeleton className="h-11 w-11 md:h-9 md:w-9" />
                <Skeleton className="h-11 w-11 md:h-9 md:w-9" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <PageHeader
        title="Downloaders"
        description="Manage download clients for automated downloads. Downloads are sent to enabled clients in priority order (lowest number first), with automatic fallback if a client fails."
        actions={
          <Button
            className="h-10 justify-center sm:h-9"
            onClick={handleAdd}
            data-testid="button-add-downloader"
          >
            <Plus className="h-4 w-4 mr-2" />
            Add Downloader
          </Button>
        }
      />

      <div className="grid gap-4">
        {sortedActiveDownloaders.length > 0 ? (
          sortedActiveDownloaders.map((downloader: Downloader) => (
            <Card
              key={downloader.id}
              className={cn(!downloader.enabled && "bg-muted/30")}
              data-testid={`card-downloader-${downloader.id}`}
            >
              <CardHeader className="space-y-2">
                {/* Row 1: name + action buttons */}
                <div className="flex items-center justify-between gap-3">
                  <CardTitle
                    className={cn(
                      "min-w-0 truncate text-base md:text-lg",
                      !downloader.enabled && "text-muted-foreground"
                    )}
                  >
                    {downloader.name}
                  </CardTitle>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => testConnectionMutation.mutate({ id: downloader.id })}
                      disabled={testingDownloaderId === downloader.id}
                      title="Test connection"
                      aria-label={`Test connection for ${downloader.name}`}
                      className="h-11 w-11 md:h-9 md:w-9"
                      data-testid={`button-test-downloader-${downloader.id}`}
                    >
                      <Activity className="h-4 w-4" />
                    </Button>
                    <Switch
                      checked={downloader.enabled}
                      onCheckedChange={(enabled) =>
                        toggleEnabledMutation.mutate({ id: downloader.id, enabled })
                      }
                      data-testid={`switch-downloader-enabled-${downloader.id}`}
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => handleEdit(downloader)}
                      aria-label={`Edit ${downloader.name}`}
                      className="h-11 w-11 md:h-9 md:w-9"
                      data-testid={`button-edit-downloader-${downloader.id}`}
                    >
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => deleteMutation.mutate(downloader.id)}
                      aria-label={`Delete ${downloader.name}`}
                      className="h-11 w-11 md:h-9 md:w-9"
                      data-testid={`button-delete-downloader-${downloader.id}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                {/* Row 2: type / protocol / status / priority */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="capitalize">
                    {downloader.type}
                  </Badge>
                  <Badge
                    className={`text-xs border-none ${getDownloadTypeColor(isUsenetDownloader(downloader.type) ? "usenet" : "torrent")}`}
                  >
                    {isUsenetDownloader(downloader.type) ? "USENET" : "TORRENT"}
                  </Badge>
                  <Badge
                    variant={downloader.enabled ? "default" : "secondary"}
                    data-testid={`status-downloader-${downloader.id}`}
                  >
                    {downloader.enabled ? (
                      <>
                        <Check className="h-3 w-3 mr-1" />
                        Enabled
                      </>
                    ) : (
                      <>
                        <X className="h-3 w-3 mr-1" />
                        Disabled
                      </>
                    )}
                  </Badge>
                  <PriorityControl
                    id={downloader.id}
                    priority={downloader.priority}
                    onSave={(id, priority) => updatePriorityMutation.mutate({ id, priority })}
                  />
                </div>
                {/* Row 3: URL */}
                <p
                  className={cn(
                    "truncate text-sm text-muted-foreground",
                    !downloader.enabled && "opacity-60"
                  )}
                >
                  {downloader.url}
                </p>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-2">
                  {!isUsenetDownloader(downloader.type) && downloader.downloadPath && (
                    <Badge variant="outline">Path: {downloader.downloadPath}</Badge>
                  )}
                  {downloader.category && (
                    <Badge variant="outline">Category: {downloader.category}</Badge>
                  )}
                  {downloader.username && <Badge variant="outline">Authenticated</Badge>}
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>No Downloaders Configured</CardTitle>
              <CardDescription>
                Add your first downloader client to enable automated downloads. Supported clients
                include Transmission, rTorrent, qBittorrent, Synology Download Station, SABnzbd, and
                NZBGet.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button onClick={handleAdd} data-testid="button-add-downloader-empty">
                Add Downloader
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="w-full md:max-w-md max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{editingDownloader ? "Edit Downloader" : "Add Downloader"}</DialogTitle>
            <DialogDescription>
              Configure a torrent or Usenet client for automated game downloads.
            </DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form
              onSubmit={form.handleSubmit(onSubmit)}
              className="flex flex-col gap-4 overflow-hidden"
            >
              <div className="overflow-y-auto px-1 space-y-3 max-h-[calc(90vh-12rem)]">
                <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <RequiredFormLabel required>Name</RequiredFormLabel>
                      <FormControl>
                        <Input
                          placeholder={
                            downloaderTypes.find((t) => t.value === form.watch("type"))?.label ??
                            "Downloader"
                          }
                          required
                          {...field}
                          data-testid="input-downloader-name"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="type"
                  render={({ field }) => (
                    <FormItem>
                      <RequiredFormLabel required>Type</RequiredFormLabel>
                      <Select
                        onValueChange={(nextType) => {
                          const previousType = field.value;
                          const useSsl = !!form.getValues("useSsl");
                          const currentPort = form.getValues("port");
                          const previousDefaultPort = getDefaultDownloaderPort(
                            previousType,
                            useSsl
                          );
                          // A cloud service forces SSL on and leaving it forces SSL off, so the
                          // default port must follow the resulting setting.
                          const nextEndpoint = getFixedEndpoint(nextType);
                          const resultingSsl = nextEndpoint
                            ? true
                            : getFixedEndpoint(previousType)
                              ? false
                              : useSsl;
                          const nextDefaultPort = getDefaultDownloaderPort(nextType, resultingSsl);

                          field.onChange(nextType);

                          // Another client's password must never become this one's credential (a
                          // TorBox API key is sent to api.torbox.app, also by Test Connection).
                          // Going back to the edited downloader's own type restores its saved value.
                          if (nextType !== previousType) {
                            form.setValue(
                              "password",
                              editingDownloader && nextType === editingDownloader.type
                                ? (editingDownloader.password ?? "")
                                : ""
                            );
                          }

                          // Cloud services are fixed endpoints: no host or port to enter.
                          if (nextEndpoint) {
                            form.setValue("url", nextEndpoint);
                            form.setValue("useSsl", true);
                            form.setValue("port", undefined);
                          } else if (getFixedEndpoint(previousType)) {
                            form.setValue("url", "");
                            form.setValue("useSsl", false);
                          }

                          if (
                            nextDefaultPort !== undefined &&
                            (currentPort == null || currentPort === previousDefaultPort)
                          ) {
                            form.setValue("port", nextDefaultPort);
                          }

                          // Only SABnzbd reads this flag. Clear it when
                          // switching away from SABnzbd so it can't
                          // silently carry a stale "true" into a saved
                          // record for another downloader type, or
                          // reappear pre-checked if the user switches back
                          // to SABnzbd without re-confirming it.
                          if (
                            nextType !== "sabnzbd" &&
                            form.getValues("allowSelfSignedCertificate")
                          ) {
                            form.setValue("allowSelfSignedCertificate", false);
                          }
                        }}
                        value={field.value}
                      >
                        <FormControl>
                          <SelectTrigger aria-required="true" data-testid="select-downloader-type">
                            <SelectValue placeholder="Select client type" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {downloaderTypes.map((type) => (
                            <SelectItem key={type.value} value={type.value}>
                              {type.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {!isCloud && (
                  <>
                    <FormField
                      control={form.control}
                      name="url"
                      render={({ field }) => (
                        <FormItem>
                          <RequiredFormLabel required>Host</RequiredFormLabel>
                          <FormControl>
                            <Input
                              placeholder="http://localhost or https://192.168.1.100"
                              required
                              {...field}
                              data-testid="input-downloader-url"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <>
                      <FormField
                        control={form.control}
                        name="port"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Port</FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                placeholder={getDownloaderPortPlaceholder(
                                  form.watch("type"),
                                  !!form.watch("useSsl")
                                )}
                                {...field}
                                value={field.value || ""}
                                onChange={(e) => field.onChange(parseIntegerInput(e.target.value))}
                                data-testid="input-downloader-port"
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="useSsl"
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2">
                            <div className="space-y-0">
                              <FormLabel className="text-sm">Use SSL</FormLabel>
                              <FormDescription className="text-xs">
                                {form.watch("type") === "qbittorrent"
                                  ? "See Options → Web UI → 'Use HTTPS instead of HTTP' in qBittorrent"
                                  : form.watch("type") === "transmission"
                                    ? "Enable HTTPS (see Settings → Web in Transmission)"
                                    : form.watch("type") === "synology"
                                      ? "DSM 7 commonly uses HTTPS on port 5001"
                                      : form.watch("type") === "sabnzbd"
                                        ? "Enable HTTPS in SABnzbd (Config → General)"
                                        : form.watch("type") === "nzbget"
                                          ? "Enable HTTPS in NZBGet (Settings → Security)"
                                          : "Enable HTTPS"}
                              </FormDescription>
                            </div>
                            <FormControl>
                              <Checkbox
                                checked={!!field.value}
                                onCheckedChange={(checked) => {
                                  const nextUseSsl = !!checked;
                                  const type = form.getValues("type");
                                  const currentPort = form.getValues("port");
                                  const previousDefaultPort = getDefaultDownloaderPort(
                                    type,
                                    !nextUseSsl
                                  );
                                  const nextDefaultPort = getDefaultDownloaderPort(
                                    type,
                                    nextUseSsl
                                  );

                                  field.onChange(checked);

                                  if (
                                    nextDefaultPort !== undefined &&
                                    (currentPort == null || currentPort === previousDefaultPort)
                                  ) {
                                    form.setValue("port", nextDefaultPort);
                                  }

                                  // Enabling SSL makes the insecure-LAN opt-in irrelevant — clear it
                                  // so it can't carry a stale true into a saved record.
                                  if (nextUseSsl) {
                                    form.setValue("allowInsecureLan", false);
                                  }
                                }}
                                data-testid="checkbox-downloader-usessl"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      {form.watch("type") === "sabnzbd" && (
                        <FormField
                          control={form.control}
                          name="allowSelfSignedCertificate"
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2">
                              <div className="space-y-0">
                                <FormLabel className="text-sm">
                                  Allow self-signed certificate
                                </FormLabel>
                                <FormDescription className="text-xs">
                                  Skips TLS certificate validation for this downloader over HTTPS.
                                  Only enable this if you trust the network path and understand it
                                  allows man-in-the-middle interception.
                                </FormDescription>
                              </div>
                              <FormControl>
                                <Checkbox
                                  checked={!!field.value}
                                  onCheckedChange={(checked) => field.onChange(!!checked)}
                                  data-testid="checkbox-downloader-allow-self-signed-certificate"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      )}
                      {!form.watch("useSsl") && (
                        <FormField
                          control={form.control}
                          name="allowInsecureLan"
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border border-amber-600/50 bg-amber-950/20 p-2">
                              <div className="space-y-0">
                                <FormLabel className="text-sm text-amber-400">
                                  Allow insecure LAN
                                </FormLabel>
                                <FormDescription className="text-xs">
                                  Permits sending passwords and API keys over plain HTTP. Only
                                  enable this if the downloader is on a trusted LAN without TLS
                                  support and you accept the risk of credentials being intercepted.
                                </FormDescription>
                              </div>
                              <FormControl>
                                <Checkbox
                                  checked={!!field.value}
                                  onCheckedChange={(checked) => field.onChange(!!checked)}
                                  data-testid="checkbox-downloader-allow-insecure-lan"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      )}
                    </>
                    <FormField
                      control={form.control}
                      name="urlPath"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>URL Path (Optional)</FormLabel>
                          <FormControl>
                            <Input
                              placeholder={
                                form.watch("type") === "rtorrent"
                                  ? "RPC2"
                                  : form.watch("type") === "sabnzbd"
                                    ? "sabnzbd"
                                    : form.watch("type") === "synology"
                                      ? "downloadstation"
                                      : ""
                              }
                              {...field}
                              value={field.value || ""}
                              data-testid="input-downloader-urlpath"
                            />
                          </FormControl>
                          <FormDescription className="text-xs">
                            Base path or endpoint (e.g. "/sabnzbd" for reverse proxy)
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="username"
                      render={({ field }) => (
                        <FormItem>
                          <RequiredFormLabel
                            required={
                              form.watch("type") === "sabnzbd" || form.watch("type") === "synology"
                            }
                          >
                            {form.watch("type") === "sabnzbd"
                              ? "API Key"
                              : form.watch("type") === "qbittorrent" ||
                                  form.watch("type") === "transmission" ||
                                  form.watch("type") === "nzbget" ||
                                  form.watch("type") === "synology"
                                ? "Username"
                                : "Username (Optional)"}
                          </RequiredFormLabel>
                          <FormControl>
                            <Input
                              placeholder={
                                form.watch("type") === "sabnzbd"
                                  ? "Enter SABnzbd API key"
                                  : "Enter username"
                              }
                              required={
                                form.watch("type") === "sabnzbd" ||
                                form.watch("type") === "synology"
                              }
                              {...field}
                              value={field.value || ""}
                              data-testid="input-downloader-username"
                            />
                          </FormControl>
                          {form.watch("type") === "sabnzbd" && (
                            <FormDescription className="text-xs">
                              Required. Found in SABnzbd Config → General → API Key.
                            </FormDescription>
                          )}
                          {(form.watch("type") === "qbittorrent" ||
                            form.watch("type") === "transmission" ||
                            form.watch("type") === "nzbget" ||
                            form.watch("type") === "synology") && (
                            <FormDescription className="text-xs">
                              {form.watch("type") === "synology"
                                ? "Required for DSM login."
                                : "Only required if this client&apos;s web UI uses authentication."}
                            </FormDescription>
                          )}
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </>
                )}
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <RequiredFormLabel
                        required={
                          form.watch("type") === "synology" ||
                          form.watch("type") === "qbittorrent" ||
                          form.watch("type") === "transmission" ||
                          form.watch("type") === "nzbget" ||
                          isTorBox ||
                          isAllDebrid
                        }
                      >
                        {form.watch("type") === "qbittorrent" ||
                        form.watch("type") === "transmission" ||
                        form.watch("type") === "nzbget" ||
                        form.watch("type") === "synology"
                          ? "Password"
                          : isTorBox || isAllDebrid
                            ? "API key"
                            : isRealDebrid
                              ? "Private API token (optional)"
                              : "Password (Optional)"}
                      </RequiredFormLabel>
                      <FormControl>
                        <Input
                          type="password"
                          placeholder={
                            isTorBox || isAllDebrid
                              ? `${cloudName} API key`
                              : isRealDebrid
                                ? "Only if not using Connect"
                                : "Enter password"
                          }
                          {...field}
                          value={field.value || ""}
                          data-testid="input-downloader-password"
                        />
                      </FormControl>
                      {(form.watch("type") === "qbittorrent" ||
                        form.watch("type") === "transmission" ||
                        form.watch("type") === "nzbget" ||
                        form.watch("type") === "synology") && (
                        <FormDescription className="text-xs">
                          {form.watch("type") === "synology"
                            ? "Required for DSM login."
                            : "Only required if this client&apos;s web UI uses authentication."}
                        </FormDescription>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {isRealDebrid && (
                  <RealDebridConnect
                    downloaderId={editingDownloader?.id ?? null}
                    connected={!!editingDownloader?.password}
                  />
                )}
                {isCloud && (
                  <HosterCapsEditor
                    caps={hosterCapsValue}
                    onChange={(next) => setSetting("hosterCaps", next)}
                  />
                )}
                {isTorBox && (
                  <div className="flex flex-row items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="space-y-0.5">
                      <Label htmlFor="torbox-fetch-mode" className="text-sm">
                        Fetch files to this server
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {torBoxLinkOnly
                          ? "Off: finished downloads stay on TorBox. Questarr gives you a download link and does not import anything."
                          : "On: finished files are copied to the staging path, then imported like any other download."}
                      </p>
                    </div>
                    <Switch
                      id="torbox-fetch-mode"
                      checked={!torBoxLinkOnly}
                      onCheckedChange={(checked) =>
                        form.setValue(
                          "settings",
                          JSON.stringify({
                            ...parseJsonObject(form.getValues("settings")),
                            fetchMode: checked ? "local" : "linkOnly",
                          })
                        )
                      }
                      data-testid="switch-torbox-fetch-mode"
                    />
                  </div>
                )}
                {isTorBox && (
                  <div className="space-y-3 rounded-lg border p-3">
                    <div className="flex flex-row items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <Label htmlFor="torbox-cached-only" className="text-sm">
                          Cached torrents only
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Refuse torrents TorBox does not already have, instead of letting it fetch
                          them from peers.
                        </p>
                      </div>
                      <Switch
                        id="torbox-cached-only"
                        checked={torBoxOptions.cachedOnly}
                        onCheckedChange={(checked) => setTorBoxSetting("cachedOnly", checked)}
                        data-testid="switch-torbox-cached-only"
                      />
                    </div>
                    <div className="flex flex-row items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <Label htmlFor="torbox-allow-private" className="text-sm">
                          Allow private tracker torrents
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Off by default: a private torrent sent to TorBox can get your tracker
                          account banned.
                        </p>
                      </div>
                      <Switch
                        id="torbox-allow-private"
                        checked={torBoxOptions.allowPrivate}
                        onCheckedChange={(checked) => setTorBoxSetting("allowPrivate", checked)}
                        data-testid="switch-torbox-allow-private"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="torbox-seed-mode" className="text-sm">
                        Seeding
                      </Label>
                      <Select
                        value={torBoxOptions.seedMode}
                        onValueChange={(value) =>
                          setTorBoxSetting("seedMode", value as TorBoxSeedMode)
                        }
                      >
                        <SelectTrigger id="torbox-seed-mode" data-testid="select-torbox-seed-mode">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="default">Account default</SelectItem>
                          <SelectItem value="auto">Auto</SelectItem>
                          <SelectItem value="seed">Always seed</SelectItem>
                          <SelectItem value="never">Never seed</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
                {!isUsenetDownloader(form.watch("type")) && !torBoxLinkOnly && (
                  <FormField
                    control={form.control}
                    name="downloadPath"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          {isCloud ? "Staging Path" : "Download Path (Optional)"}
                        </FormLabel>
                        <FormControl>
                          <Input
                            placeholder={
                              form.watch("type") === "synology"
                                ? "video/downloads"
                                : isCloud
                                  ? "/data/debrid-staging"
                                  : "/home/downloads/games"
                            }
                            {...field}
                            value={field.value || ""}
                            data-testid="input-downloader-path"
                          />
                        </FormControl>
                        {isCloud && (
                          <FormDescription className="text-xs">
                            Required. Completed files are copied here from {cloudName}, then
                            imported like any other download.
                          </FormDescription>
                        )}
                        {form.watch("type") === "synology" && (
                          <FormDescription className="text-xs">
                            Use a shared-folder-relative destination such as{" "}
                            <code>video/downloads</code>; avoid absolute <code>/volume1/...</code>{" "}
                            paths.
                          </FormDescription>
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
                <FormField
                  control={form.control}
                  name="category"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Category</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="games"
                          {...field}
                          value={field.value || ""}
                          data-testid="input-downloader-category"
                        />
                      </FormControl>
                      <FormDescription className="text-xs">
                        {form.watch("type") === "qbittorrent"
                          ? "Adding a category avoids conflicts with unrelated downloads"
                          : form.watch("type") === "transmission"
                            ? "Creates a subdirectory in the output directory. Label for downloads in downloader"
                            : form.watch("type") === "synology"
                              ? "Optional Questarr label only. Synology stores downloads by destination path."
                              : form.watch("type") === "sabnzbd" || form.watch("type") === "nzbget"
                                ? "Category for NZBs in downloader (path is managed by category settings)"
                                : "Label for downloads in downloader"}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {(form.watch("type") === "sabnzbd" || form.watch("type") === "nzbget") && (
                  <ArchivePasswordField form={form} />
                )}
                {form.watch("type") === "qbittorrent" && (
                  <FormField
                    control={form.control}
                    name="addStopped"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Initial State</FormLabel>
                        <Select
                          onValueChange={(value) => {
                            if (value === "stopped") {
                              field.onChange(true);
                              // Store "stopped" in settings
                              const currentSettings = form.getValues("settings") || "{}";
                              const settings = JSON.parse(currentSettings);
                              settings.initialState = "stopped";
                              form.setValue("settings", JSON.stringify(settings));
                            } else if (value === "force-started") {
                              field.onChange(false);
                              // Store "force-started" in settings
                              const currentSettings = form.getValues("settings") || "{}";
                              const settings = JSON.parse(currentSettings);
                              settings.initialState = "force-started";
                              form.setValue("settings", JSON.stringify(settings));
                            } else {
                              // "started" - default
                              field.onChange(false);
                              // Remove initialState from settings
                              const currentSettings = form.getValues("settings") || "{}";
                              const settings = JSON.parse(currentSettings);
                              delete settings.initialState;
                              form.setValue("settings", JSON.stringify(settings));
                            }
                          }}
                          value={(() => {
                            try {
                              const settings = JSON.parse(form.watch("settings") || "{}");
                              return settings.initialState || (field.value ? "stopped" : "started");
                            } catch {
                              return field.value ? "stopped" : "started";
                            }
                          })()}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="select-initial-state">
                              <SelectValue placeholder="Select initial state" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="started">Started</SelectItem>
                            <SelectItem value="force-started">Force started</SelectItem>
                            <SelectItem value="stopped">Stopped</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormDescription className="text-xs">
                          Forced downloads do not abide by seed restrictions
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
                <FormField
                  control={form.control}
                  name="priority"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Priority</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min="1"
                          max="100"
                          {...field}
                          onChange={(e) => field.onChange(parsePriorityInput(e.target.value, 1))}
                          data-testid="input-downloader-priority"
                        />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Lower = higher priority. Auto-fallback if fails.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {(form.watch("type") === "rtorrent" || form.watch("type") === "transmission") && (
                  <div className="space-y-2 rounded-lg border p-3 bg-muted/30">
                    <h3 className="text-sm font-semibold mb-2">Advanced Settings</h3>
                    {form.watch("type") === "transmission" && (
                      <FormField
                        control={form.control}
                        name="useSsl"
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2 bg-background">
                            <div className="space-y-0">
                              <FormLabel className="text-sm">Use SSL</FormLabel>
                              <FormDescription className="text-xs">
                                Enable HTTPS (see Settings → Web in Transmission)
                              </FormDescription>
                            </div>
                            <FormControl>
                              <Checkbox
                                checked={!!field.value}
                                onCheckedChange={field.onChange}
                                data-testid="checkbox-downloader-usessl"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    )}
                    {form.watch("type") === "rtorrent" && (
                      <>
                        <FormField
                          control={form.control}
                          name="addStopped"
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2 bg-background">
                              <div className="space-y-0">
                                <FormLabel className="text-sm">Add Stopped</FormLabel>
                                <FormDescription className="text-xs">
                                  Add downloads in paused state
                                </FormDescription>
                              </div>
                              <FormControl>
                                <Checkbox
                                  checked={!!field.value}
                                  onCheckedChange={field.onChange}
                                  data-testid="checkbox-downloader-addstopped"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="removeCompleted"
                          render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2 bg-background">
                              <div className="space-y-0">
                                <FormLabel className="text-sm">Remove Completed</FormLabel>
                                <FormDescription className="text-xs">
                                  Remove downloads from downloader after completion
                                </FormDescription>
                              </div>
                              <FormControl>
                                <Checkbox
                                  checked={!!field.value}
                                  onCheckedChange={field.onChange}
                                  data-testid="checkbox-downloader-removecompleted"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="postImportCategory"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Post-Import Category (Optional)</FormLabel>
                              <FormControl>
                                <Input
                                  placeholder="completed-games"
                                  {...field}
                                  value={field.value || ""}
                                  data-testid="input-downloader-postimportcategory"
                                />
                              </FormControl>
                              <FormDescription className="text-xs">
                                Category after download completes
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsDialogOpen(false)}
                  data-testid="button-cancel"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={async () => {
                    const isValid = await form.trigger();
                    if (!isValid) {
                      return;
                    }

                    const formData = form.getValues();
                    // A saved Real-Debrid account or TorBox key lives server-side only: test the saved
                    // downloader (which has the OAuth tokens) unless a token was typed in.
                    if (
                      ((editingDownloader?.type === "realdebrid" && isRealDebrid) ||
                        (editingDownloader?.type === "torbox" && isTorBox) ||
                        (editingDownloader?.type === "alldebrid" && isAllDebrid)) &&
                      (!formData.password || formData.password === SAVED_PASSWORD_PLACEHOLDER)
                    ) {
                      testConnectionMutation.mutate({ id: editingDownloader.id });
                      return;
                    }
                    testConnectionMutation.mutate({ formData });
                  }}
                  disabled={testingDownloaderId !== null}
                  data-testid="button-test-connection-dialog"
                >
                  <Activity className="h-4 w-4 mr-2" />
                  {testingDownloaderId === "new" ? "Testing..." : "Test Connection"}
                </Button>
                <Button
                  type="submit"
                  disabled={addMutation.isPending || updateMutation.isPending}
                  data-testid="button-save-downloader"
                >
                  {addMutation.isPending || updateMutation.isPending
                    ? "Saving..."
                    : editingDownloader
                      ? "Update"
                      : "Add"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

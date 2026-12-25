import { isSameProwlarrUrl } from "@shared/prowlarr-url";
import { useCallback, useMemo, useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiFetch, queryClient, clearSearchCache } from "@/lib/queryClient";
import { refreshIndexerQueries } from "@/lib/indexers-cache";
import { asZodType, cn, compareEnabledPriorityName } from "@/lib/utils";
import { Plus, Edit, Trash2, Check, X, Activity, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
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
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertIndexerSchema, type Indexer, type InsertIndexer } from "@shared/schema";
import { useToast } from "@/hooks/use-toast";
import { MultiSelect, type MultiSelectOption } from "@/components/ui/multi-select";
import PageHeader from "@/components/PageHeader";

// Standard Newznab/Torznab gaming categories offered when syncing from
// Prowlarr, since no single indexer's caps apply to the whole batch.
const PROWLARR_SYNC_CATEGORIES: MultiSelectOption[] = [
  { value: "1000", label: "Console" },
  { value: "1010", label: "Console > NDS" },
  { value: "1020", label: "Console > PSP" },
  { value: "1030", label: "Console > Wii" },
  { value: "1040", label: "Console > Xbox" },
  { value: "1050", label: "Console > Xbox 360" },
  { value: "1080", label: "Console > PS3" },
  { value: "1110", label: "Console > 3DS" },
  { value: "1120", label: "Console > PS Vita" },
  { value: "1130", label: "Console > Wii U" },
  { value: "1140", label: "Console > Xbox One" },
  { value: "1180", label: "Console > PS4" },
  { value: "4000", label: "PC" },
  { value: "4050", label: "PC > Games" },
];

// Marker the server sends instead of the saved Prowlarr API key; sending it
// back means "use the saved key" (only accepted for the saved URL).
const SAVED_KEY_PLACEHOLDER = "********";

interface SavedProwlarrSettings {
  url: string;
  apiKey: string;
  allowInsecureLan: boolean;
  priority: number | null;
  categories: string[];
}

function isPlainHttpUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  // The server assumes http:// when no scheme is given.
  return trimmed !== "" && !trimmed.startsWith("https://");
}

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
        onChange={(e) => setValue(Number.parseInt(e.target.value, 10) || 1)}
        onBlur={(e) => save(Number.parseInt(e.target.value, 10) || 1)}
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

export default function IndexersPage() {
  const { toast } = useToast();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isProwlarrDialogOpen, setIsProwlarrDialogOpen] = useState(false);
  const [prowlarrUrl, setProwlarrUrl] = useState("");
  const [prowlarrApiKey, setProwlarrApiKey] = useState("");
  const [prowlarrInsecureLan, setProwlarrInsecureLan] = useState(false);
  // Set once the user toggles the box: from then on its state is a decision
  // to apply, including unticking to revoke an earlier opt-in.
  const [prowlarrInsecureLanTouched, setProwlarrInsecureLanTouched] = useState(false);
  const [prowlarrPriority, setProwlarrPriority] = useState("");
  const [prowlarrCategories, setProwlarrCategories] = useState<string[]>([]);
  const prowlarrNeedsInsecureLan = isPlainHttpUrl(prowlarrUrl) && !prowlarrInsecureLan;
  const prowlarrPriorityValue =
    prowlarrPriority.trim() === "" ? undefined : Number(prowlarrPriority);
  const prowlarrPriorityInvalid =
    prowlarrPriorityValue !== undefined &&
    (!Number.isInteger(prowlarrPriorityValue) ||
      prowlarrPriorityValue < 1 ||
      prowlarrPriorityValue > 100);
  const [editingIndexer, setEditingIndexer] = useState<Indexer | null>(null);
  const [testingIndexerId, setTestingIndexerId] = useState<string | null>(null);
  const [availableCategories, setAvailableCategories] = useState<MultiSelectOption[]>([]);
  const [loadingCategories, setLoadingCategories] = useState(false);

  const { data: indexers = [], isLoading } = useQuery<Indexer[]>({
    queryKey: ["/api/indexers"],
  });

  const { data: savedProwlarrSettings } = useQuery<SavedProwlarrSettings | null>({
    queryKey: ["/api/indexers/prowlarr/settings"],
    enabled: isProwlarrDialogOpen,
  });
  const [prowlarrPrefilled, setProwlarrPrefilled] = useState(false);

  // Prefill the dialog once per opening with the last successful sync, so
  // later refetches never overwrite what the user is typing. Any edit made
  // before the saved settings arrive also counts as "done": the user's input
  // wins over a slow response.
  useEffect(() => {
    if (!isProwlarrDialogOpen) {
      setProwlarrPrefilled(false);
      setProwlarrInsecureLanTouched(false);
      return;
    }
    if (prowlarrPrefilled || !savedProwlarrSettings) return;
    setProwlarrUrl(savedProwlarrSettings.url);
    setProwlarrApiKey(savedProwlarrSettings.apiKey);
    setProwlarrInsecureLan(savedProwlarrSettings.allowInsecureLan);
    setProwlarrPriority(
      savedProwlarrSettings.priority === null ? "" : String(savedProwlarrSettings.priority)
    );
    setProwlarrCategories(savedProwlarrSettings.categories);
    setProwlarrPrefilled(true);
  }, [isProwlarrDialogOpen, prowlarrPrefilled, savedProwlarrSettings]);

  const handleProwlarrUrlChange = useCallback(
    (value: string) => {
      setProwlarrPrefilled(true);
      setProwlarrUrl(value);
      // The saved key is only valid for the saved URL; ask for it again elsewhere.
      if (
        prowlarrApiKey === SAVED_KEY_PLACEHOLDER &&
        !isSameProwlarrUrl(savedProwlarrSettings?.url, value)
      ) {
        setProwlarrApiKey("");
      }
    },
    [prowlarrApiKey, savedProwlarrSettings]
  );

  const sortedIndexers = useMemo(() => {
    return [...indexers].sort(compareEnabledPriorityName);
  }, [indexers]);

  const syncProwlarrMutation = useMutation({
    mutationFn: async () => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch("/api/indexers/prowlarr/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: prowlarrUrl,
          apiKey: prowlarrApiKey,
          // A box left untouched and unticked keeps each indexer's own setting;
          // ticking opts in, and unticking it revokes the opt-in.
          ...(prowlarrInsecureLan || prowlarrInsecureLanTouched
            ? { allowInsecureLan: prowlarrInsecureLan }
            : {}),
          ...(prowlarrPriorityValue === undefined ? {} : { priority: prowlarrPriorityValue }),
          ...(prowlarrCategories.length > 0 ? { categories: prowlarrCategories } : {}),
        }),
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.details?.[0]?.msg || error.error || "Failed to sync from Prowlarr");
      }
      return response.json();
    },
    onSuccess: (data) => {
      clearSearchCache();
      setIsProwlarrDialogOpen(false);
      toast({
        title: "Sync successful",
        description: data.message,
      });
    },
    onSettled: async () => {
      // A failed sync can still persist HTTP consent revocation locally.
      await Promise.all([
        refreshIndexerQueries(queryClient),
        queryClient.invalidateQueries({ queryKey: ["/api/indexers/prowlarr/settings"] }),
      ]);
    },
    onError: (error) => {
      toast({
        title: "Sync failed",
        description: error instanceof Error ? error.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  const addMutation = useMutation({
    mutationFn: async (data: InsertIndexer) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch("/api/indexers", {
        method: "POST",
        headers,
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error("Failed to add indexer");
      return response.json();
    },
    onSuccess: () => {
      void refreshIndexerQueries(queryClient);
      clearSearchCache();
      setIsDialogOpen(false);
      setEditingIndexer(null);
      toast({ title: "Indexer added successfully" });
    },
    onError: () => {
      toast({ title: "Failed to add indexer", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<InsertIndexer> }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/indexers/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error("Failed to update indexer");
      return response.json();
    },
    onSuccess: () => {
      void refreshIndexerQueries(queryClient);
      clearSearchCache();
      setIsDialogOpen(false);
      setEditingIndexer(null);
      toast({ title: "Indexer updated successfully" });
    },
    onError: () => {
      toast({ title: "Failed to update indexer", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiFetch(`/api/indexers/${id}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("Failed to delete indexer");
    },
    onSuccess: () => {
      void refreshIndexerQueries(queryClient);
      clearSearchCache();
      toast({ title: "Indexer deleted successfully" });
    },
    onError: () => {
      toast({ title: "Failed to delete indexer", variant: "destructive" });
    },
  });

  const toggleEnabledMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/indexers/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled }),
      });
      if (!response.ok) throw new Error("Failed to toggle indexer");
      return response.json();
    },
    onSuccess: () => {
      void refreshIndexerQueries(queryClient);
      clearSearchCache();
    },
  });

  const updatePriorityMutation = useMutation({
    mutationFn: async ({ id, priority }: { id: string; priority: number }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const response = await apiFetch(`/api/indexers/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ priority }),
      });
      if (!response.ok) throw new Error("Failed to update priority");
      return response.json();
    },
    onSuccess: () => {
      void refreshIndexerQueries(queryClient);
      clearSearchCache();
    },
  });

  const testConnectionMutation = useMutation({
    mutationFn: async (data: { id?: string; formData?: InsertIndexer }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (data.id) {
        // Test existing indexer by ID
        const response = await apiFetch(`/api/indexers/${data.id}/test`, {
          method: "POST",
          headers,
        });
        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Failed to test indexer connection");
        }
        return response.json() as Promise<{ success: boolean; message: string }>;
      } else if (data.formData) {
        // Test with form data (new indexer)
        const response = await apiFetch(`/api/indexers/test`, {
          method: "POST",
          headers,
          body: JSON.stringify(data.formData),
        });
        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Failed to test indexer connection");
        }
        return response.json() as Promise<{ success: boolean; message: string }>;
      } else {
        throw new Error("Either id or formData must be provided");
      }
    },
    onMutate: (data) => {
      setTestingIndexerId(data.id || "new");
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
      setTestingIndexerId(null);
    },
  });

  const form = useForm<InsertIndexer>({
    resolver: zodResolver(asZodType<InsertIndexer>(insertIndexerSchema)),
    defaultValues: {
      name: "",
      url: "",
      apiKey: "",
      enabled: true,
      priority: 1,
      categories: [],
      rssEnabled: true,
      autoSearchEnabled: true,
      allowInsecureLan: false,
      timeoutSeconds: null,
    },
  });

  const onSubmit = (data: InsertIndexer) => {
    if (editingIndexer) {
      updateMutation.mutate({ id: editingIndexer.id, data });
    } else {
      addMutation.mutate(data);
    }
  };

  const fetchCategories = async (indexerId: string) => {
    setLoadingCategories(true);
    try {
      const response = await apiFetch(`/api/indexers/${indexerId}/categories`);
      if (response.ok) {
        const categories = (await response.json()) as { id: string; name: string }[];
        setAvailableCategories(
          categories.map((cat) => ({
            label: `${cat.name} (${cat.id})`,
            value: cat.id,
          }))
        );
      } else {
        toast({
          title: "Failed to fetch categories",
          description: "Using manual input instead",
          variant: "destructive",
        });
        setAvailableCategories([]);
      }
    } catch (error) {
      console.error("Error fetching categories:", error);
      toast({
        title: "Failed to fetch categories",
        description: "Using manual input instead",
        variant: "destructive",
      });
      setAvailableCategories([]);
    } finally {
      setLoadingCategories(false);
    }
  };

  const handleEdit = (indexer: Indexer) => {
    setEditingIndexer(indexer);
    form.reset({
      name: indexer.name,
      protocol: indexer.protocol || "torznab",
      url: indexer.url,
      apiKey: indexer.apiKey,
      enabled: indexer.enabled,
      priority: indexer.priority,
      categories: indexer.categories || [],
      rssEnabled: indexer.rssEnabled,
      autoSearchEnabled: indexer.autoSearchEnabled,
      allowInsecureLan: indexer.allowInsecureLan ?? false,
      timeoutSeconds: indexer.timeoutSeconds ?? null,
    });
    setIsDialogOpen(true);
    // Fetch available categories from the indexer
    void fetchCategories(indexer.id);
  };

  const handleAdd = () => {
    setEditingIndexer(null);
    form.reset({
      name: "",
      protocol: "torznab",
      url: "",
      apiKey: "",
      enabled: true,
      priority: 1,
      categories: [],
      rssEnabled: true,
      autoSearchEnabled: true,
      allowInsecureLan: false,
      timeoutSeconds: null,
    });
    setAvailableCategories([]);
    setIsDialogOpen(true);
  };

  if (isLoading) {
    return (
      <div className="h-full overflow-auto p-4 sm:p-6">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-4 w-64" />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Skeleton className="h-10 sm:h-9 sm:w-36" />
            <Skeleton className="h-10 sm:h-9 sm:w-32" />
          </div>
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="mb-4 rounded-lg border bg-card p-4 sm:p-6">
            <div className="flex justify-between items-start gap-3">
              <div className="space-y-2 flex-1">
                <Skeleton className="h-5 w-40" />
                <div className="flex flex-wrap gap-2">
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-5 w-20" />
                  <Skeleton className="h-5 w-16" />
                </div>
              </div>
              <div className="flex gap-1.5">
                <Skeleton className="h-9 w-9" />
                <Skeleton className="h-9 w-9" />
                <Skeleton className="h-9 w-9" />
                <Skeleton className="h-9 w-9" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-4 sm:p-6">
      <PageHeader
        title="Indexers"
        description="Manage Torznab and Newznab indexers for game discovery"
        actions={
          <>
            <Button
              variant="outline"
              className="h-10 justify-center sm:h-9"
              onClick={() => setIsProwlarrDialogOpen(true)}
              data-testid="button-sync-prowlarr"
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Sync Prowlarr
            </Button>
            <Button
              className="h-10 justify-center sm:h-9"
              onClick={handleAdd}
              data-testid="button-add-indexer"
            >
              <Plus className="h-4 w-4 mr-2" />
              Add Indexer
            </Button>
          </>
        }
      />

      <div className="grid gap-4">
        {sortedIndexers.length > 0 ? (
          sortedIndexers.map((indexer: Indexer) => (
            <Card
              key={indexer.id}
              className={cn(!indexer.enabled && "bg-muted/30")}
              data-testid={`card-indexer-${indexer.id}`}
            >
              <CardHeader>
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
                    <CardTitle
                      className={cn(
                        "min-w-0 break-words text-lg",
                        !indexer.enabled && "text-muted-foreground"
                      )}
                    >
                      {indexer.name}
                    </CardTitle>
                    <Badge
                      variant={indexer.protocol === "torznab" ? "default" : "secondary"}
                      className="uppercase"
                    >
                      {indexer.protocol === "newznab"
                        ? "Newznab"
                        : indexer.protocol === "g4u"
                          ? "g4u.to"
                          : indexer.protocol === "hydra"
                            ? "Hydra catalog"
                            : "Torznab"}
                    </Badge>
                    <Badge
                      variant={indexer.enabled ? "default" : "secondary"}
                      data-testid={`status-indexer-${indexer.id}`}
                    >
                      {indexer.enabled ? (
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
                      id={indexer.id}
                      priority={indexer.priority}
                      onSave={(id, priority) => updatePriorityMutation.mutate({ id, priority })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => testConnectionMutation.mutate({ id: indexer.id })}
                      disabled={testingIndexerId === indexer.id}
                      title="Test connection"
                      aria-label={`Test connection for ${indexer.name}`}
                      data-testid={`button-test-indexer-${indexer.id}`}
                    >
                      <Activity className="h-4 w-4" />
                    </Button>
                    <Switch
                      checked={indexer.enabled}
                      onCheckedChange={(enabled) =>
                        toggleEnabledMutation.mutate({ id: indexer.id, enabled })
                      }
                      data-testid={`switch-indexer-enabled-${indexer.id}`}
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => handleEdit(indexer)}
                      aria-label={`Edit ${indexer.name}`}
                      data-testid={`button-edit-indexer-${indexer.id}`}
                    >
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => deleteMutation.mutate(indexer.id)}
                      aria-label={`Delete ${indexer.name}`}
                      data-testid={`button-delete-indexer-${indexer.id}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <CardDescription
                  className={cn("break-all", !indexer.enabled && "text-muted-foreground")}
                >
                  {indexer.url}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-2">
                  {indexer.rssEnabled && <Badge variant="outline">RSS Enabled</Badge>}
                  {indexer.autoSearchEnabled && <Badge variant="outline">Auto Search</Badge>}
                  {indexer.categories && indexer.categories.length > 0 && (
                    <Badge variant="outline">{indexer.categories.length} Categories</Badge>
                  )}
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>No Indexers Configured</CardTitle>
              <CardDescription>
                Add your first Torznab indexer to start discovering games. Popular options include
                Jackett, Prowlarr, or direct Torznab-compatible trackers.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button onClick={handleAdd} data-testid="button-add-indexer-empty">
                Add Indexer
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingIndexer ? "Edit Indexer" : "Add Indexer"}</DialogTitle>
            <DialogDescription>
              Configure a Torznab (torrent) or Newznab (Usenet) indexer for game discovery and
              downloads.
            </DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <RequiredFormLabel required>Name</RequiredFormLabel>
                    <FormControl>
                      <Input
                        placeholder="Jackett"
                        required
                        {...field}
                        data-testid="input-indexer-name"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="protocol"
                render={({ field }) => (
                  <FormItem>
                    <RequiredFormLabel required>Protocol</RequiredFormLabel>
                    <Select onValueChange={field.onChange} value={field.value || "torznab"}>
                      <FormControl>
                        <SelectTrigger aria-required="true" data-testid="select-indexer-protocol">
                          <SelectValue placeholder="Select protocol" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="torznab">Torznab (Torrent)</SelectItem>
                        <SelectItem value="newznab">Newznab (Usenet)</SelectItem>
                        <SelectItem value="g4u">g4u.to (Usenet)</SelectItem>
                        <SelectItem value="hydra">Hydra catalog (JSON, magnet links)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormDescription>
                      Torznab for torrent indexers, Newznab for Usenet indexers, g4u.to for the
                      g4u.to VIP API, Hydra catalog for a public JSON file you provide the HTTPS
                      address of
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="url"
                render={({ field }) => (
                  <FormItem>
                    <RequiredFormLabel required>
                      {form.watch("protocol") === "newznab"
                        ? "Newznab URL"
                        : form.watch("protocol") === "g4u"
                          ? "g4u.to URL"
                          : form.watch("protocol") === "hydra"
                            ? "Catalog URL"
                            : "Torznab URL"}
                    </RequiredFormLabel>
                    <FormControl>
                      <Input
                        placeholder={
                          form.watch("protocol") === "newznab"
                            ? "http://localhost:8080/api"
                            : form.watch("protocol") === "g4u"
                              ? "https://api.g4u.to/api"
                              : form.watch("protocol") === "hydra"
                                ? "https://example.com/catalog.json"
                                : "http://localhost:9117/api/v2.0/indexers/all/results/torznab/"
                        }
                        required
                        {...field}
                        data-testid="input-indexer-url"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {form.watch("protocol") !== "hydra" && (
                <>
                  <FormField
                    control={form.control}
                    name="apiKey"
                    render={({ field }) => (
                      <FormItem>
                        <RequiredFormLabel required>API Key</RequiredFormLabel>
                        <FormControl>
                          <Input
                            type="password"
                            placeholder="Enter API key"
                            required
                            {...field}
                            data-testid="input-indexer-apikey"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="allowInsecureLan"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-2">
                        <div className="space-y-0">
                          <FormLabel className="text-sm">Allow insecure LAN connection</FormLabel>
                          <FormDescription className="text-xs">
                            Sends the API key over plain HTTP (no encryption). Only enable this for
                            a trusted local-network indexer that does not support HTTPS. Enabling
                            this on an internet-facing indexer exposes your API key in clear text.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Checkbox
                            checked={!!field.value}
                            onCheckedChange={(checked) => field.onChange(!!checked)}
                            data-testid="checkbox-indexer-allow-insecure-lan"
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </>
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
                        onChange={(e) => field.onChange(Number.parseInt(e.target.value) || 1)}
                        data-testid="input-indexer-priority"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="timeoutSeconds"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Request timeout (seconds)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min="1"
                        max="300"
                        placeholder="Default (30)"
                        value={field.value ?? ""}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          field.onChange(Number.isFinite(parsed) ? parsed : null);
                        }}
                        data-testid="input-indexer-timeout"
                      />
                    </FormControl>
                    <FormDescription className="text-xs">
                      Leave empty to use the default. Raise it for a slow indexer, lower it so a
                      stuck one does not hold up searches. After a 429 (Too Many Requests) the
                      indexer is paused automatically, following its Retry-After.
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="categories"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Categories</FormLabel>
                    <FormControl>
                      <MultiSelect
                        options={availableCategories}
                        selected={field.value || []}
                        onChange={field.onChange}
                        placeholder={
                          loadingCategories
                            ? "Loading categories..."
                            : availableCategories.length > 0
                              ? "Select categories..."
                              : "Save indexer first to load categories"
                        }
                        emptyMessage="No categories available"
                        disabled={
                          loadingCategories || (!editingIndexer && availableCategories.length === 0)
                        }
                        data-testid="multi-select-categories"
                      />
                    </FormControl>
                    <FormDescription>
                      {editingIndexer
                        ? "Select the Torznab categories to search. Leave empty to use all available categories."
                        : "Add the indexer first, then edit it to select categories."}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end space-x-2">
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
                    testConnectionMutation.mutate({ formData });
                  }}
                  disabled={testingIndexerId !== null}
                  data-testid="button-test-connection-dialog"
                >
                  <Activity className="h-4 w-4 mr-2" />
                  {testingIndexerId === "new" ? "Testing..." : "Test Connection"}
                </Button>
                <Button
                  type="submit"
                  disabled={addMutation.isPending || updateMutation.isPending}
                  data-testid="button-save-indexer"
                >
                  {addMutation.isPending || updateMutation.isPending
                    ? "Saving..."
                    : editingIndexer
                      ? "Update"
                      : "Add"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={isProwlarrDialogOpen} onOpenChange={setIsProwlarrDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Sync from Prowlarr</DialogTitle>
            <DialogDescription>
              Automatically import all your indexers from Prowlarr. This will add new indexers and
              update existing ones.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="prowlarr-url" className="text-sm font-medium leading-none">
                Prowlarr URL
              </label>
              <Input
                id="prowlarr-url"
                placeholder="http://localhost:9696"
                value={prowlarrUrl}
                onChange={(e) => handleProwlarrUrlChange(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="prowlarr-apikey" className="text-sm font-medium leading-none">
                API Key
              </label>
              <Input
                id="prowlarr-apikey"
                type="password"
                placeholder="Enter Prowlarr API Key"
                value={prowlarrApiKey}
                onChange={(e) => {
                  setProwlarrPrefilled(true);
                  setProwlarrApiKey(e.target.value);
                }}
                aria-describedby={
                  prowlarrApiKey === SAVED_KEY_PLACEHOLDER ? "prowlarr-apikey-saved" : undefined
                }
              />
              {prowlarrApiKey === SAVED_KEY_PLACEHOLDER && (
                <p id="prowlarr-apikey-saved" className="text-xs text-muted-foreground">
                  Using the saved key. Type a new one to replace it.
                </p>
              )}
            </div>
            <section
              aria-labelledby="prowlarr-defaults-heading"
              className="space-y-3 rounded-lg border p-3"
            >
              <div className="space-y-1">
                <h3 id="prowlarr-defaults-heading" className="text-sm font-medium leading-none">
                  Apply to all synced indexers
                </h3>
                <p className="text-xs text-muted-foreground">
                  Leave a field empty to keep what Prowlarr or the existing indexer already has.
                </p>
              </div>
              <div className="flex flex-row items-start justify-between gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="prowlarr-insecure-lan"
                    className="text-sm font-medium leading-none"
                  >
                    Allow insecure LAN connection
                  </label>
                  <p className="text-xs text-muted-foreground">
                    Required when Prowlarr is reached over plain HTTP, otherwise the API key is not
                    sent and every indexer answers 401. Only for a trusted local network.
                  </p>
                </div>
                <Checkbox
                  id="prowlarr-insecure-lan"
                  className="mt-0.5"
                  checked={prowlarrInsecureLan}
                  onCheckedChange={(checked) => {
                    setProwlarrInsecureLan(checked === true);
                    setProwlarrInsecureLanTouched(true);
                    setProwlarrPrefilled(true);
                  }}
                  aria-describedby={
                    prowlarrNeedsInsecureLan ? "prowlarr-insecure-lan-warning" : undefined
                  }
                  data-testid="checkbox-prowlarr-insecure-lan"
                />
              </div>
              {prowlarrNeedsInsecureLan && (
                <p
                  id="prowlarr-insecure-lan-warning"
                  className="text-xs text-amber-700 in-[.dark]:text-amber-500"
                  data-testid="text-prowlarr-insecure-lan-warning"
                >
                  This Prowlarr URL uses plain HTTP. Unless you tick the box above, Questarr will
                  not send the API key and the synced indexers will answer 401.
                </p>
              )}
              <div className="space-y-2">
                <label htmlFor="prowlarr-priority" className="text-sm font-medium leading-none">
                  Priority
                </label>
                <Input
                  id="prowlarr-priority"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="100"
                  placeholder="Keep Prowlarr's priority"
                  value={prowlarrPriority}
                  onChange={(e) => {
                    setProwlarrPrefilled(true);
                    setProwlarrPriority(e.target.value);
                  }}
                  aria-invalid={prowlarrPriorityInvalid}
                  aria-describedby={prowlarrPriorityInvalid ? "prowlarr-priority-error" : undefined}
                  data-testid="input-prowlarr-priority"
                />
                {prowlarrPriorityInvalid && (
                  <p id="prowlarr-priority-error" className="text-xs text-destructive">
                    Priority must be a whole number between 1 and 100.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <span id="prowlarr-categories-label" className="text-sm font-medium leading-none">
                  Categories
                </span>
                <MultiSelect
                  options={PROWLARR_SYNC_CATEGORIES}
                  selected={prowlarrCategories}
                  onChange={(selected) => {
                    setProwlarrPrefilled(true);
                    setProwlarrCategories(selected);
                  }}
                  placeholder="Keep existing categories"
                  emptyMessage="No categories available"
                  aria-labelledby="prowlarr-categories-label"
                  data-testid="multi-select-prowlarr-categories"
                />
              </div>
            </section>
            <div className="flex justify-end space-x-2">
              <Button
                variant="outline"
                onClick={() => setIsProwlarrDialogOpen(false)}
                data-testid="button-cancel-prowlarr"
              >
                Cancel
              </Button>
              <Button
                onClick={() => syncProwlarrMutation.mutate()}
                disabled={
                  syncProwlarrMutation.isPending ||
                  !prowlarrUrl ||
                  !prowlarrApiKey ||
                  prowlarrPriorityInvalid
                }
                data-testid="button-sync-prowlarr-confirm"
              >
                {syncProwlarrMutation.isPending ? (
                  <>
                    <Activity className="mr-2 h-4 w-4 animate-spin" />
                    Syncing...
                  </>
                ) : (
                  "Sync Indexers"
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Pencil, Plus, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { ApiError, apiRequest } from "@/lib/queryClient";
import type { HardwareProfile } from "@shared/schema";
import type { HardwarePreset } from "@shared/hardware-presets";

const PROFILES_KEY = ["/api/hardware-profiles"] as const;
const PRESETS_KEY = ["/api/hardware-presets"] as const;
const NO_PRESET = "none";

interface Draft {
  name: string;
  presetKey: string;
  cpuName: string;
  gpuName: string;
  ramGb: string;
  vramGb: string;
  diskGb: string;
  os: string;
  isDefaultFilter: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  presetKey: NO_PRESET,
  cpuName: "",
  gpuName: "",
  ramGb: "",
  vramGb: "",
  diskGb: "",
  os: "",
  isDefaultFilter: false,
};

function mbToGb(mb: number | null): string {
  // Four decimals keep every whole number of MB intact when the value is read back.
  return mb === null ? "" : String(Number((mb / 1024).toFixed(4)));
}

/** An empty field means "unknown" (null); anything else must be a number of GB or it is invalid. */
function gbToMb(gb: string): number | null | undefined {
  if (!gb.trim()) return null;
  const parsed = Number(gb.trim().replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 1024) : undefined;
}

const SIZE_FIELDS = [
  ["ramGb", "Memory"],
  ["vramGb", "Video memory"],
  ["diskGb", "Free disk space"],
] as const;

function invalidSizeLabels(draft: Draft): string[] {
  return SIZE_FIELDS.filter(([key]) => gbToMb(draft[key]) === undefined).map(([, label]) => label);
}

function draftFromProfile(profile: HardwareProfile): Draft {
  return {
    name: profile.name,
    presetKey: profile.presetKey ?? NO_PRESET,
    cpuName: profile.cpuName ?? "",
    gpuName: profile.gpuName ?? "",
    ramGb: mbToGb(profile.ramMb),
    vramGb: mbToGb(profile.vramMb),
    diskGb: mbToGb(profile.diskFreeMb),
    os: profile.os ?? "",
    isDefaultFilter: profile.isDefaultFilter,
  };
}

function draftFromPreset(preset: HardwarePreset, current: Draft): Draft {
  return {
    ...current,
    name: current.name || preset.label,
    presetKey: preset.key,
    cpuName: preset.cpuName,
    gpuName: preset.gpuName,
    ramGb: mbToGb(preset.ramMb),
    vramGb: mbToGb(preset.vramMb),
    os: preset.os,
  };
}

function bodyFromDraft(draft: Draft) {
  const text = (value: string) => value.trim() || null;
  return {
    name: draft.name.trim(),
    kind: draft.presetKey === NO_PRESET ? "custom" : "preset",
    presetKey: draft.presetKey === NO_PRESET ? null : draft.presetKey,
    cpuName: text(draft.cpuName),
    gpuName: text(draft.gpuName),
    ramMb: gbToMb(draft.ramGb) ?? null,
    vramMb: gbToMb(draft.vramGb) ?? null,
    diskFreeMb: gbToMb(draft.diskGb) ?? null,
    os: text(draft.os),
    isDefaultFilter: draft.isDefaultFilter,
  };
}

function summary(profile: HardwareProfile): string {
  const parts = [
    profile.gpuName,
    profile.ramMb === null ? null : `${mbToGb(profile.ramMb)} GB RAM`,
    profile.diskFreeMb === null ? null : `${mbToGb(profile.diskFreeMb)} GB free`,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : "No hardware details yet";
}

/** The player's PCs and handhelds, used to compare games with their Steam requirements. */
export function HardwareSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const {
    data: profileData,
    isError: profilesFailed,
    isPending: profilesLoading,
    refetch: refetchProfiles,
  } = useQuery<HardwareProfile[]>({ queryKey: PROFILES_KEY });
  const { data: presetData } = useQuery<HardwarePreset[]>({ queryKey: PRESETS_KEY });
  const profiles = useMemo(() => (Array.isArray(profileData) ? profileData : []), [profileData]);
  const presets = useMemo(() => (Array.isArray(presetData) ? presetData : []), [presetData]);

  // `null` means the form is closed; "new" is a profile that does not exist yet.
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [toDelete, setToDelete] = useState<HardwareProfile | null>(null);
  // Bumped whenever the form is opened or closed, so a late save only closes its own form.
  const editorSession = useRef(0);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
  const fail = (fallback: string) => (error: Error) =>
    toast({
      description: error instanceof ApiError ? error.message : fallback,
      variant: "destructive",
    });

  const save = useMutation<void, Error, { id: string | "new"; draft: Draft; session: number }>({
    mutationFn: async ({ id, draft: value }) => {
      if (id === "new") await apiRequest("POST", "/api/hardware-profiles", bodyFromDraft(value));
      else await apiRequest("PATCH", `/api/hardware-profiles/${id}`, bodyFromDraft(value));
    },
    onSuccess: (_result, variables) => {
      if (editorSession.current === variables.session) setEditingId(null);
      refresh();
    },
    onError: fail("Could not save the profile"),
  });

  const remove = useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await apiRequest("DELETE", `/api/hardware-profiles/${id}`);
    },
    onSuccess: (_result, id) => {
      setToDelete(null);
      setEditingId((current) => {
        if (current !== id) return current;
        editorSession.current += 1;
        return null;
      });
      refresh();
    },
    onError: fail("Could not delete the profile"),
  });

  const badSizes = invalidSizeLabels(draft);

  const open = (id: string | "new", next: Draft) => {
    editorSession.current += 1;
    setEditingId(id);
    setDraft(next);
  };

  const closeEditor = () => {
    editorSession.current += 1;
    setEditingId(null);
  };

  const onPreset = (key: string) => {
    const preset = presets.find((candidate) => candidate.key === key);
    setDraft(preset ? draftFromPreset(preset, draft) : { ...draft, presetKey: NO_PRESET });
  };

  const field = (
    id: string,
    label: string,
    key: keyof Draft,
    props: { inputMode?: "decimal" } = {}
  ) => (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={String(draft[key])}
        maxLength={key === "cpuName" || key === "gpuName" ? 200 : 100}
        inputMode={props.inputMode}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </div>
  );

  return (
    <Card id="hardware-config">
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2 text-lg">
          <Cpu className="h-5 w-5" />
          Hardware
        </CardTitle>
        <CardDescription>
          Describe the PCs and handhelds you play on, so Questarr can compare them with each game's
          Steam requirements. Profiles stay on this server and are never shared.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {profilesLoading && <p className="text-sm text-muted-foreground">Loading profiles…</p>}
        {profilesFailed && (
          <p role="alert" className="text-sm text-destructive">
            Your profiles could not be loaded.{" "}
            <button type="button" className="underline" onClick={() => void refetchProfiles()}>
              Retry
            </button>
          </p>
        )}
        {!profilesLoading && !profilesFailed && profiles.length === 0 && editingId === null && (
          <p className="text-sm text-muted-foreground">No hardware profile yet.</p>
        )}

        {profiles.length > 0 && (
          <ul className="divide-y rounded-md border" aria-label="Your hardware profiles">
            {profiles.map((profile) => (
              <li key={profile.id} className="flex flex-wrap items-center gap-2 p-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                    <span className="break-words">{profile.name}</span>
                    {profile.isDefaultFilter && <Badge variant="secondary">Library filter</Badge>}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">{summary(profile)}</p>
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-10 w-10"
                  aria-label={`Edit profile ${profile.name}`}
                  onClick={() => open(profile.id, draftFromProfile(profile))}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-10 w-10"
                  aria-label={`Delete profile ${profile.name}`}
                  onClick={() => setToDelete(profile)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {editingId === null ? (
          <Button type="button" onClick={() => open("new", EMPTY_DRAFT)}>
            <Plus className="mr-1 h-4 w-4" />
            Add profile
          </Button>
        ) : (
          <form
            className="space-y-3 rounded-md border p-3"
            aria-label={editingId === "new" ? "New hardware profile" : "Edit hardware profile"}
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.name.trim() && badSizes.length === 0)
                save.mutate({ id: editingId, draft, session: editorSession.current });
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="hardware-preset">Start from a device</Label>
              <Select value={draft.presetKey} onValueChange={onPreset}>
                <SelectTrigger id="hardware-preset">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PRESET}>Custom hardware</SelectItem>
                  {presets.map((preset) => (
                    <SelectItem key={preset.key} value={preset.key}>
                      {preset.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {field("hardware-name", "Profile name", "name")}
            {field("hardware-cpu", "Processor", "cpuName")}
            {field("hardware-gpu", "Graphics card", "gpuName")}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {field("hardware-ram", "Memory (GB)", "ramGb", { inputMode: "decimal" })}
              {field("hardware-vram", "Video memory (GB)", "vramGb", { inputMode: "decimal" })}
              {field("hardware-disk", "Free disk space (GB)", "diskGb", { inputMode: "decimal" })}
            </div>
            {field("hardware-os", "Operating system", "os")}
            <div className="flex min-h-10 items-center justify-between gap-3">
              <Label htmlFor="hardware-default">Use for the library filter by default</Label>
              <Switch
                id="hardware-default"
                checked={draft.isDefaultFilter}
                onCheckedChange={(checked) => setDraft({ ...draft, isDefaultFilter: checked })}
              />
            </div>
            {badSizes.length > 0 && (
              <p role="alert" className="text-sm text-destructive">
                {badSizes.join(", ")}: enter a number of GB, or leave it empty if you do not know.
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="submit"
                disabled={!draft.name.trim() || badSizes.length > 0 || save.isPending}
              >
                Save profile
              </Button>
              <Button type="button" variant="ghost" onClick={closeEditor}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </CardContent>

      <AlertDialog open={toDelete !== null} onOpenChange={(isOpen) => !isOpen && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the profile “{toDelete?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Your games are not changed. You can add the profile again at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => toDelete && remove.mutate(toDelete.id)}>
              Delete profile
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

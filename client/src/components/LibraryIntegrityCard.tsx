import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  INTEGRITY_LABELS,
  INTERVAL_LABELS,
  integrityTone,
  throttleLabel,
  type IntegrityFile,
  type IntegrityStatus,
} from "./integrity-status";

interface IntegritySummary {
  intervalMinutes: number;
  throttleMbPerSecond: number;
  intervalOptions: number[];
  throttleOptions: number[];
  lastRunAt: number | null;
  progress: { running: boolean; total: number; done: number; currentFile: string | null };
  gamesChecked: number;
  counts: Record<IntegrityStatus, number>;
  problems: Array<{
    gameId: string;
    title: string;
    status: IntegrityStatus;
    files: IntegrityFile[];
  }>;
}

const SUMMARY_KEY = ["/api/integrity"];

/** Settings panel for the library integrity audit: schedule, manual run and what it found. */
export function LibraryIntegrityCard() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<IntegritySummary>({
    queryKey: SUMMARY_KEY,
    queryFn: async () => (await apiRequest("GET", "/api/integrity")).json(),
    // Follow a running check closely; otherwise refresh slowly so a scheduled run shows up.
    refetchInterval: (query) => (query.state.data?.progress?.running ? 2000 : 60_000),
  });

  const settings = useMutation({
    mutationFn: async (body: { intervalMinutes?: number; throttleMbPerSecond?: number }) =>
      apiRequest("PUT", "/api/integrity/settings", body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SUMMARY_KEY }),
    onError: (error: Error) =>
      toast({ title: "Could not save", description: error.message, variant: "destructive" }),
  });
  const run = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/integrity/run"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SUMMARY_KEY }),
    onError: (error: Error) =>
      toast({ title: "Could not start", description: error.message, variant: "destructive" }),
  });
  const cancel = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/integrity/cancel"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SUMMARY_KEY }),
  });

  const running = data?.progress?.running ?? false;
  const percent =
    running && data && data.progress.total > 0
      ? Math.round((data.progress.done / data.progress.total) * 100)
      : 0;

  return (
    <div className="flex flex-col space-y-3" data-testid="library-integrity">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="flex items-center gap-2 text-sm font-medium">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Check File Integrity
          </p>
          <p className="text-xs text-muted-foreground">
            Verify game files against the SFV, MD5 or SHA256 file shipped with the release, or
            against the checksum recorded the first time they were seen. Catches silent corruption
            and incomplete archives.
          </p>
        </div>
        {running ? (
          <Button
            variant="outline"
            size="sm"
            className="w-full shrink-0 sm:w-auto"
            onClick={() => cancel.mutate()}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="w-full shrink-0 gap-2 sm:w-auto"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Check Now
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={String(data?.intervalMinutes ?? 0)}
          onValueChange={(v) => settings.mutate({ intervalMinutes: Number(v) })}
        >
          <SelectTrigger className="h-9 w-[190px]" aria-label="Automatic integrity check interval">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(data?.intervalOptions ?? [0]).map((minutes) => (
              <SelectItem key={minutes} value={String(minutes)}>
                {INTERVAL_LABELS[minutes] ?? `Every ${minutes} minutes`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={String(data?.throttleMbPerSecond ?? 50)}
          onValueChange={(v) => settings.mutate({ throttleMbPerSecond: Number(v) })}
        >
          <SelectTrigger className="h-9 w-[160px]" aria-label="Read speed limit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(data?.throttleOptions ?? [50]).map((mb) => (
              <SelectItem key={mb} value={String(mb)}>
                {throttleLabel(mb)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {running && data && (
        <div className="space-y-1" role="status">
          <Progress value={percent} aria-label="Integrity check progress" />
          <p className="truncate text-xs text-muted-foreground">
            {data.progress.done} / {data.progress.total} files
            {data.progress.currentFile ? ` · ${data.progress.currentFile}` : ""}
          </p>
        </div>
      )}

      {data?.counts && data.gamesChecked > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {(Object.keys(INTEGRITY_LABELS) as IntegrityStatus[]).map((status) => (
            <Badge key={status} variant="outline" className={integrityTone(status)}>
              {INTEGRITY_LABELS[status]}: {data.counts[status]}
            </Badge>
          ))}
          {data.lastRunAt && (
            <span className="text-muted-foreground">
              Last check attempt {new Date(data.lastRunAt).toLocaleString()}
            </span>
          )}
        </div>
      )}

      {data?.problems && data.problems.length > 0 && (
        <ul className="space-y-2 rounded-md border border-border p-3 text-xs">
          {data.problems.map((problem) => (
            <li key={problem.gameId}>
              <p className={`font-medium ${integrityTone(problem.status)}`}>
                {problem.title} · {INTEGRITY_LABELS[problem.status]}
              </p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {problem.files.map((file) => (
                  <li key={file.gameFileId}>
                    {file.fileName}
                    {file.detail ? `: ${file.detail}` : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

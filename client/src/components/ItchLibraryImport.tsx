import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { SettingsCard } from "@/components/ui/settings-card";
import { Download } from "lucide-react";
import type { ItchLibraryJobView } from "@shared/itch-library";

interface PreviewGame {
  itchGameId: number;
  title: string;
  alreadyTracked: boolean;
}
interface JobResponse {
  job: ItchLibraryJobView | null;
}
const JOB_KEY = ["/api/itch/library/import/jobs/current"];
const PAGE_SIZE = 50;
const count = (value: number) => value.toLocaleString("en-US");
/** Queued and running jobs still own their account’s import reservation. */
const active = (job?: ItchLibraryJobView | null) =>
  job?.state === "queued" || job?.state === "running";
const RESULT_LABELS = {
  added: "Added as Owned",
  duplicate: "Already tracked — progress preserved",
  not_found: "No eligible IGDB match — skipped",
  failed: "Import failed — retry this game",
};
/** Show sanitized API messages while keeping transport errors out of the interface. */
function errorText(error: Error): string {
  return error instanceof ApiError
    ? error.message
    : "Could not complete the itch.io library request. Try again.";
}

/** Preview a paginated library and follow a persistent server job without losing selection. */
export function ItchLibraryImport() {
  const queryClient = useQueryClient();
  const [games, setGames] = useState<PreviewGame[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [previewedJobId, setPreviewedJobId] = useState<string | null>(null);
  const progress = useQuery<JobResponse>({
    queryKey: JOB_KEY,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    queryFn: async () => (await apiRequest("GET", JOB_KEY[0]!)).json(),
    refetchInterval: (query) => (active(query.state.data?.job) ? 2000 : false),
    retry: false,
  });
  const job = progress.data?.job;
  const jobId = job?.id;
  const jobState = job?.state;
  useEffect(() => {
    if (jobId && jobState !== "queued" && jobState !== "running") {
      queryClient.invalidateQueries({ queryKey: ["/api/games"] });
    }
  }, [jobId, jobState, queryClient]);

  const preview = useMutation({
    mutationFn: async () =>
      (await apiRequest("GET", "/api/itch/library")).json() as Promise<{ games: PreviewGame[] }>,
    onSuccess: (data) => {
      // A fresh server preview supersedes historical job results (e.g. after deletion).
      // Active/new jobs may still overlay writes made after the preview.
      setPreviewedJobId(active(job) ? null : (job?.id ?? null));
      setGames(data.games);
      setSelected(
        new Set(data.games.filter((game) => !game.alreadyTracked).map((game) => game.itchGameId))
      );
      setPage(0);
    },
  });
  /** Switch from preview selection to the accepted job and refetch its current checkpoint. */
  function followJob(data: JobResponse) {
    setPreviewedJobId(null);
    queryClient.setQueryData(JOB_KEY, data);
    queryClient.invalidateQueries({ queryKey: JOB_KEY });
    setSelected(new Set());
  }
  const importGames = useMutation({
    mutationFn: async (gameIds: number[]) =>
      (
        await apiRequest("POST", "/api/itch/library/import/jobs", { gameIds })
      ).json() as Promise<JobResponse>,
    onSuccess: followJob,
    onError: () => queryClient.invalidateQueries({ queryKey: JOB_KEY }),
  });
  const retry = useMutation({
    mutationFn: async () =>
      (
        await apiRequest("POST", "/api/itch/library/import/jobs/retry")
      ).json() as Promise<JobResponse>,
    onSuccess: followJob,
    onError: () => queryClient.invalidateQueries({ queryKey: JOB_KEY }),
  });
  const status = useQuery<{ configured: boolean }>({
    queryKey: ["/api/itch"],
    queryFn: async () => (await apiRequest("GET", "/api/itch")).json(),
    retry: false,
  });
  const [keyInput, setKeyInput] = useState("");
  const saveKey = useMutation({
    mutationFn: async (apiKey: string) =>
      (await apiRequest("PUT", "/api/itch/credentials", { apiKey })).json(),
    onSuccess: () => {
      setKeyInput("");
      setGames(null);
      queryClient.invalidateQueries({ queryKey: ["/api/itch"] });
    },
  });
  const pending = preview.isPending || importGames.isPending || retry.isPending || active(job);
  const error =
    saveKey.error || preview.error || importGames.error || retry.error || progress.error;
  const tracked = useMemo(
    () =>
      new Set([
        ...(games?.filter((game) => game.alreadyTracked).map((game) => game.itchGameId) ?? []),
        ...(job?.id !== previewedJobId ? (job?.completedIds ?? []) : []),
      ]),
    [games, job?.id, job?.completedIds, previewedJobId]
  );
  let jobStatus = "Import complete";
  if (active(job)) jobStatus = "Import in progress";
  else if (job?.state === "failed") jobStatus = "Import needs attention";
  const selectedIds = [...selected].filter((id) => !tracked.has(id));
  const visible =
    games?.filter((game) => game.title.toLowerCase().includes(search.toLowerCase())) ?? [];
  const eligible = visible.filter((game) => !tracked.has(game.itchGameId));
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const pageGames = visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  return (
    <SettingsCard
      id="itch-library-import"
      icon={Download}
      title="Import owned itch.io games"
      description="Import the games you own on itch.io. New games are added as Owned; existing progress, statuses and files stay unchanged. This action does not start downloads."
      footer={
        <Button
          variant="outline"
          disabled={pending || !status.data?.configured}
          onClick={() => {
            importGames.reset();
            retry.reset();
            preview.mutate();
          }}
        >
          {preview.isPending ? "Reading itch.io library…" : "Preview owned games"}
        </Button>
      }
    >
      <p className="text-xs text-muted-foreground">
        Requires an itch.io API key (itch.io → Settings → API keys) and configured IGDB. Only games
        whose title exactly matches one IGDB game are imported; the others are skipped and listed in
        the results.
      </p>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          saveKey.mutate(keyInput);
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          aria-label="itch.io API key"
          placeholder={
            status.data?.configured
              ? "API key saved — enter a new one to replace it"
              : "itch.io API key"
          }
          value={keyInput}
          onChange={(event) => setKeyInput(event.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={!keyInput.trim() || saveKey.isPending}>
          {saveKey.isPending ? "Checking…" : "Save key"}
        </Button>
        {status.data?.configured && (
          <Button
            type="button"
            variant="ghost"
            disabled={saveKey.isPending}
            onClick={() => saveKey.mutate("")}
          >
            Remove key
          </Button>
        )}
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(error)}
        </p>
      )}
      {job && (
        <div className="rounded-md border bg-muted/30 p-4 space-y-3">
          <output className="block space-y-3" aria-label="itch.io import status">
            <span className="block font-medium">{jobStatus}</span>
            <progress
              aria-label="itch.io import progress"
              className="w-full h-2 accent-primary"
              value={job.processed}
              max={job.total}
            />
            <span className="block text-sm">
              Processed {count(job.processed)} of {count(job.total)} games
            </span>
            <span className="block text-xs text-muted-foreground">
              Added {count(job.added)} · Already tracked {count(job.duplicates)} · Skipped{" "}
              {count(job.skipped)} · Failed {count(job.failed)}
            </span>
          </output>
          {active(job) && (
            <p className="text-xs text-muted-foreground">
              You can leave this page. Progress is saved and unfinished imports resume after a
              server restart.
            </p>
          )}
          {job.message && <p className="text-sm">{job.message}</p>}
          {job.canRetry && (
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                preview.reset();
                importGames.reset();
                retry.mutate();
              }}
            >
              Retry unfinished games
            </Button>
          )}
          {job.recentResults.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer">Recent results</summary>
              <div className="mt-2 space-y-1">
                {job.recentResults.map((row) => (
                  <p key={row.itchGameId}>
                    {row.title}: {RESULT_LABELS[row.outcome]}
                  </p>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      {games && (
        <>
          <p className="text-sm">
            {count(games.length)} games on itch.io · {count(selectedIds.length)} selected
          </p>
          <Input
            aria-label="Filter owned itch.io games"
            placeholder="Filter owned itch.io games…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pending || !eligible.length}
              onClick={() =>
                setSelected(
                  (current) => new Set([...current, ...eligible.map((game) => game.itchGameId)])
                )
              }
            >
              Select all matching ({count(eligible.length)})
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending || !selectedIds.length}
              onClick={() => setSelected(new Set())}
            >
              Clear selection
            </Button>
          </div>
          <Button
            className="w-full sm:w-auto"
            disabled={pending || !selectedIds.length}
            onClick={() => {
              preview.reset();
              retry.reset();
              importGames.mutate(selectedIds);
            }}
          >
            {importGames.isPending
              ? "Starting import…"
              : `Import selected (${count(selectedIds.length)})`}
          </Button>
          <div className="max-h-64 overflow-y-auto rounded-md border p-3 space-y-3">
            {!visible.length && <p className="text-sm text-muted-foreground">No games match.</p>}
            {pageGames.map((game) => (
              <label key={game.itchGameId} className="flex items-start gap-3 text-sm">
                <Checkbox
                  aria-label={`Import ${game.title}`}
                  disabled={pending || tracked.has(game.itchGameId)}
                  checked={selected.has(game.itchGameId) && !tracked.has(game.itchGameId)}
                  onCheckedChange={(checked) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (checked === true) next.add(game.itchGameId);
                      else next.delete(game.itchGameId);
                      return next;
                    })
                  }
                />
                <span className="min-w-0 break-words">
                  {game.title}
                  {tracked.has(game.itchGameId) && (
                    <span className="text-muted-foreground"> · Already tracked</span>
                  )}
                </span>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </Button>
            <span>
              Page {count(currentPage + 1)} of {count(pages)}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= pages - 1}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </SettingsCard>
  );
}

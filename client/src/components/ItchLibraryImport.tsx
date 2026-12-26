import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LibraryImportPanel, type LibraryImportConfig } from "@/components/LibraryImportPanel";

const ITCH_IMPORT: LibraryImportConfig = {
  id: "itch-library-import",
  provider: "itch.io",
  where: "on itch.io",
  title: "Import owned itch.io games",
  description:
    "Import the games you own on itch.io. New games are added as Owned; existing progress, statuses and files stay unchanged. This action does not start downloads.",
  requirements:
    "Requires an itch.io API key (itch.io → Settings → API keys) and configured IGDB. Only games whose title exactly matches one IGDB game are imported; the others are skipped. The results list the latest games processed.",
  apiBase: "/api/itch/library",
  idKey: "itchGameId",
  bodyKey: "gameIds",
  completedKey: "completedIds",
};

/** The itch.io API key form and the shared import panel. */
export function ItchLibraryImport({ embedded = false }: Readonly<{ embedded?: boolean }>) {
  const queryClient = useQueryClient();
  const [keyInput, setKeyInput] = useState("");
  // Bumped when the key changes, so a preview of the previous account is discarded.
  const [keyVersion, setKeyVersion] = useState(0);
  const status = useQuery<{ configured: boolean }>({
    queryKey: ["/api/itch"],
    queryFn: async () => (await apiRequest("GET", "/api/itch")).json(),
    retry: false,
  });
  const saveKey = useMutation({
    mutationFn: async (apiKey: string) =>
      (await apiRequest("PUT", "/api/itch/credentials", { apiKey })).json(),
    onSuccess: () => {
      setKeyInput("");
      setKeyVersion((version) => version + 1);
      queryClient.invalidateQueries({ queryKey: ["/api/itch"] });
    },
  });
  const configured = Boolean(status.data?.configured);
  const statusFailed = status.isError;
  return (
    <LibraryImportPanel
      key={keyVersion}
      config={ITCH_IMPORT}
      embedded={embedded}
      canPreview={configured}
      header={
        <>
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
              disabled={saveKey.isPending}
              aria-label="itch.io API key"
              placeholder={
                configured ? "API key saved — enter a new one to replace it" : "itch.io API key"
              }
              value={keyInput}
              onChange={(event) => {
                if (!saveKey.isPending) saveKey.reset();
                setKeyInput(event.target.value);
              }}
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={!keyInput.trim() || saveKey.isPending}
            >
              {saveKey.isPending ? "Checking…" : "Save key"}
            </Button>
            {configured && (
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
          {statusFailed && (
            <p role="alert" className="text-sm text-destructive">
              Could not load the itch.io key status.{" "}
              <button type="button" className="underline" onClick={() => status.refetch()}>
                Retry
              </button>
            </p>
          )}
          {saveKey.error && (
            <p role="alert" className="text-sm text-destructive">
              {saveKey.error instanceof ApiError
                ? saveKey.error.message
                : "Could not save the itch.io API key. Try again."}
            </p>
          )}
        </>
      }
    />
  );
}

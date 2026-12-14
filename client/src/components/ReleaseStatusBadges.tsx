import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { GrabbedState, VersionMarker } from "@/lib/release-markers";

const GRABBED: Record<GrabbedState, { label: string; hint: string; className: string }> = {
  downloaded: {
    label: "Downloaded",
    hint: "This release was already downloaded for this game",
    className: "border-emerald-500/50 text-emerald-500",
  },
  downloading: {
    label: "Downloading",
    hint: "This release is being downloaded for this game",
    className: "border-blue-500/50 text-blue-500",
  },
  grabbed: {
    label: "Grabbed",
    hint: "This release was already sent to a downloader for this game",
    className: "border-muted-foreground/40 text-muted-foreground",
  },
  aborted: {
    label: "Aborted",
    hint: "This release was grabbed for this game before, but the download was aborted",
    className: "border-destructive/50 text-destructive",
  },
};

const VERSION: Record<VersionMarker, { label: string; hint: string; className: string }> = {
  newer: {
    label: "Newer",
    hint: "Its version is newer than the installed one",
    className: "border-emerald-500/50 text-emerald-500",
  },
  maybe_newer: {
    label: "Maybe newer",
    hint: "An update whose version can't be compared with the installed one: it counts towards the update badge",
    className: "border-amber-500/50 text-amber-500",
  },
};

/** Whether a search result was grabbed already and how it compares to the installed version. */
export default function ReleaseStatusBadges({
  grabbed,
  version,
  className,
}: Readonly<{
  grabbed: GrabbedState | null;
  version: VersionMarker | null;
  className?: string;
}>) {
  if (!grabbed && !version) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      {grabbed && (
        <Badge
          variant="outline"
          title={GRABBED[grabbed].hint}
          className={cn("h-5 px-1.5 text-[10px]", GRABBED[grabbed].className)}
        >
          {GRABBED[grabbed].label}
        </Badge>
      )}
      {version && (
        <Badge
          variant="outline"
          title={VERSION[version].hint}
          className={cn("h-5 px-1.5 text-[10px]", VERSION[version].className)}
        >
          {VERSION[version].label}
        </Badge>
      )}
    </div>
  );
}

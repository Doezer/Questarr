import * as React from "react";
import { ChevronDown } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type ConnectionTone = "ok" | "warn" | "muted";

export interface ConnectionStatus {
  label: string;
  tone?: ConnectionTone;
}

const TONE_CLASSES: Record<ConnectionTone, string> = {
  ok: "border-emerald-600/50 text-emerald-700 in-[.dark]:border-emerald-500/50 in-[.dark]:text-emerald-400",
  warn: "border-amber-600/50 text-amber-700 in-[.dark]:border-amber-500/50 in-[.dark]:text-amber-500",
  muted: "text-muted-foreground",
};

/** A labelled set of connection rows that share one rounded container. */
export function ConnectionGroup({
  title,
  children,
}: Readonly<{ title: string; children: React.ReactNode }>) {
  const headingId = React.useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h2
        id={headingId}
        className="px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {title}
      </h2>
      <div className="divide-y overflow-hidden rounded-xl border bg-card border-card-border">
        {children}
      </div>
    </section>
  );
}

export interface ConnectionRowProps {
  /** Stable id of the row, used for the toggle button and the panel. */
  id: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: React.ReactNode;
  /** One line under the title, e.g. what the service is for. */
  summary?: React.ReactNode;
  status?: ConnectionStatus;
  /** Small extras next to the title that are not part of the toggle (e.g. a help popover). */
  accessory?: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * One external service on the Connections page: a compact header with its status, and the
 * existing settings cards underneath, shown flat when the row is open. The panel stays mounted
 * while closed so edits that are not saved yet survive opening another row.
 */
export function ConnectionRow({
  id,
  icon: Icon,
  title,
  summary,
  status,
  accessory,
  open,
  onOpenChange,
  children,
}: Readonly<ConnectionRowProps>) {
  const buttonId = `${id}-toggle`;
  const panelId = `${id}-panel`;
  return (
    <div id={id} className={cn(open && "bg-muted/30")}>
      <div className="flex items-center gap-2 pr-2">
        <button
          type="button"
          id={buttonId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onOpenChange(!open)}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md px-4 py-2 text-left outline-none hover-elevate focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden={true} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium leading-tight">{title}</span>
            {summary && (
              <span className="block truncate text-xs text-muted-foreground">{summary}</span>
            )}
          </span>
          {status && (
            <Badge
              variant="outline"
              className={cn("shrink-0", TONE_CLASSES[status.tone ?? "muted"])}
            >
              {status.label}
            </Badge>
          )}
          <ChevronDown
            className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
              open && "rotate-180"
            )}
            aria-hidden="true"
          />
        </button>
        {accessory}
      </div>
      <div
        id={panelId}
        role="region"
        aria-labelledby={buttonId}
        hidden={!open}
        className={cn(
          "space-y-6 border-t px-4 py-4",
          // The row header replaces each card's frame and title; its description stays.
          "[&_.shadcn-card]:border-0 [&_.shadcn-card]:bg-transparent [&_.shadcn-card]:shadow-none",
          "[&_.shadcn-card>[data-card-header]]:p-0 [&_.shadcn-card>[data-card-header]]:pb-4",
          "[&_.shadcn-card>[data-card-header]>:first-child]:sr-only",
          "[&_.shadcn-card>div:not([data-card-header])]:p-0"
        )}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Which row is open. Only one is open at a time. A link such as `#igdb-config` opens the row
 * that holds that anchor and scrolls to it, also when only the hash changes.
 */
export function useOpenConnection(anchors: Readonly<Record<string, string>>, ready: boolean) {
  const [openId, setOpenId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!ready) return;
    const follow = () => {
      const hash = window.location.hash.slice(1);
      const rowId = hash && Object.hasOwn(anchors, hash) ? anchors[hash] : undefined;
      if (!rowId) return;
      setOpenId(rowId);
      // The panel is hidden until React commits; scroll once it is shown.
      requestAnimationFrame(() =>
        document.getElementById(hash)?.scrollIntoView({ block: "start" })
      );
    };
    follow();
    const events = ["pushState", "replaceState", "hashchange"];
    for (const event of events) window.addEventListener(event, follow);
    return () => {
      for (const event of events) window.removeEventListener(event, follow);
    };
  }, [anchors, ready]);

  return {
    isOpen: (id: string) => openId === id,
    setOpen: (id: string) => (open: boolean) => setOpenId(open ? id : null),
  };
}

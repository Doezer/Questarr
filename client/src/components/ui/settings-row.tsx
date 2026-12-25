import * as React from "react";
import { ChevronDown } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type SettingsRowTone = "ok" | "warn" | "muted";

export interface SettingsRowStatus {
  label: string;
  tone?: SettingsRowTone;
}

const TONE_CLASSES: Record<SettingsRowTone, string> = {
  ok: "border-emerald-600/50 text-emerald-700 in-[.dark]:border-emerald-500/50 in-[.dark]:text-emerald-400",
  warn: "border-amber-600/50 text-amber-700 in-[.dark]:border-amber-500/50 in-[.dark]:text-amber-500",
  muted: "text-muted-foreground",
};

/** A labelled set of connection rows that share one rounded container. */
export function SettingsRowGroup({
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

export interface SettingsRowProps {
  /** Stable id of the row, used for the toggle button and the panel. */
  id: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: React.ReactNode;
  /** One line under the title, e.g. what the service is for. */
  summary?: React.ReactNode;
  status?: SettingsRowStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * One setting group on a settings page: a compact header with its status, and the
 * existing settings cards underneath, shown flat when the row is open. The panel stays mounted
 * while closed so edits that are not saved yet survive opening another row.
 */
export function SettingsRow({
  id,
  icon: Icon,
  title,
  summary,
  status,
  open,
  onOpenChange,
  children,
}: Readonly<SettingsRowProps>) {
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
      </div>
      <div
        id={panelId}
        role="region"
        aria-labelledby={buttonId}
        hidden={!open}
        className={cn(
          "space-y-6 border-t px-4 py-4",
          // The row header replaces each card's frame and title; its description stays.
          "[&>.shadcn-card]:border-0 [&>.shadcn-card]:bg-transparent [&>.shadcn-card]:shadow-none",
          "[&>.shadcn-card>[data-card-header]]:p-0 [&>.shadcn-card>[data-card-header]]:pb-4",
          // Keep a header that holds an action (a button or a switch) in view; only a bare title goes.
          "[&>.shadcn-card>[data-card-header]>:first-child:not(:has(button,[role=switch],select))]:sr-only",
          "[&>.shadcn-card>div:not([data-card-header])]:p-0"
        )}
      >
        {children}
      </div>
    </div>
  );
}

export interface OpenSettingsRowOptions {
  /** Which row holds each anchor, so a link such as `#igdb-config` opens it. */
  anchors: Readonly<Record<string, string>>;
  /** False while the page is loading or another page is shown; links are followed once true. */
  ready: boolean;
  /** Identifies the page; every row is closed again when it changes. */
  scope: string;
}

/**
 * Which row is open. Only one is open at a time. A link such as `#igdb-config` opens the row
 * that holds that anchor and scrolls to it, also when only the hash changes.
 */
export function useOpenSettingsRow({ anchors, ready, scope }: Readonly<OpenSettingsRowOptions>) {
  const [openId, setOpenId] = React.useState<string | null>(null);

  React.useEffect(() => {
    setOpenId(null);
  }, [scope]);

  React.useEffect(() => {
    if (!ready) return;
    const follow = () => {
      const hash = window.location.hash.slice(1);
      const rowId = hash && Object.hasOwn(anchors, hash) ? anchors[hash] : undefined;
      if (!rowId) return;
      setOpenId(rowId);
      // The panel is hidden until React commits; scroll once it is shown.
      // Fall back to the row itself when the anchor element is not rendered (for example a card
      // that hides itself while it has nothing to show).
      requestAnimationFrame(() =>
        (document.getElementById(hash) ?? document.getElementById(rowId))?.scrollIntoView({
          block: "start",
        })
      );
    };
    follow();
    const events = ["pushState", "replaceState", "hashchange"];
    for (const event of events) window.addEventListener(event, follow);
    return () => {
      for (const event of events) window.removeEventListener(event, follow);
    };
  }, [anchors, ready, scope]);

  return {
    isOpen: (id: string) => openId === id,
    setOpen: (id: string) => (open: boolean) => setOpenId(open ? id : null),
  };
}

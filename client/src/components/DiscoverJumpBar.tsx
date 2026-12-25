import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface JumpTarget {
  /** DOM id of the section the chip scrolls to. */
  id: string;
  label: string;
}

interface DiscoverJumpBarProps {
  targets: readonly JumpTarget[];
  className?: string;
}

/** Scrolls a section into view, honouring the reduced motion preference. */
export function scrollToSection(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

/**
 * One sticky row of chips that jumps between the Discover sections, so the long page keeps its
 * navigation within thumb reach instead of forcing a scroll back to the top.
 */
export default function DiscoverJumpBar({ targets, className }: DiscoverJumpBarProps) {
  return (
    <nav
      aria-label="Discover sections"
      className={cn(
        "sticky top-0 z-20 -mx-6 border-b bg-background/90 px-6 py-2 backdrop-blur",
        className
      )}
      data-testid="discover-jump-bar"
    >
      <ul className="flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none]">
        {targets.map((t) => (
          <li key={t.id} className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 rounded-full px-4 sm:min-h-9"
              onClick={() => scrollToSection(t.id)}
              data-testid={`jump-${t.id}`}
            >
              {t.label}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

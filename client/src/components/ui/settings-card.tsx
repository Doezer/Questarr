import * as React from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export interface SettingsCardProps {
  /** Optional anchor id so links such as /settings#steam-config can scroll to the card. */
  id?: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Card-level actions, e.g. a Save or Preview button: right-aligned under a rule. */
  footer?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

/**
 * The one container every settings section uses: icon + h2 title + description in the header,
 * the controls in the content, and card-level actions in a right-aligned footer. Actions that
 * belong to a sub-block (a status box, an import step) stay inside that block.
 */
export function SettingsCard({
  id,
  icon: Icon,
  title,
  description,
  footer,
  className,
  children,
}: Readonly<SettingsCardProps>) {
  const titleId = React.useId();
  return (
    <Card id={id} role="region" aria-labelledby={titleId} className={className}>
      <CardHeader>
        <div className="flex items-center space-x-3">
          <Icon className="h-5 w-5 text-muted-foreground" aria-hidden={true} />
          <CardTitle as="h2" id={titleId} className="text-lg">
            {title}
          </CardTitle>
        </div>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4">
        {children}
        {footer && <div className="flex justify-end gap-2 border-t pt-4">{footer}</div>}
      </CardContent>
    </Card>
  );
}

/** A titled step inside a settings card, separated from the rest by a rule. */
export function SettingsSubsection({
  title,
  headingId,
  className,
  children,
  ...props
}: Readonly<React.HTMLAttributes<HTMLElement> & { title: React.ReactNode; headingId: string }>) {
  return (
    <section
      aria-labelledby={headingId}
      className={cn("space-y-2 border-t pt-4", className)}
      {...props}
    >
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      {children}
    </section>
  );
}

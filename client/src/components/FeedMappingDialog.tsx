import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { RssFeed, RssFeedMapping } from "@shared/schema";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface FeedPreview {
  fields: string[];
  items: Array<Record<string, string>>;
  /** Per item and field: URLs in the full value (the displayed one may be cut). */
  urlCounts?: Array<Record<string, number>>;
  /** Per item: URLs in the usual text fields ("any text field"). */
  textUrlCounts?: number[];
}

/** Radix Select cannot hold an empty value: this stands for "no field chosen". */
const ANY_FIELD = "__any__";

interface FeedMappingDialogProps {
  feed: RssFeed;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * How many URLs the chosen field (or, by default, the usual text fields) holds. This is a raw count:
 * on refresh Questarr keeps only links to hosters your debrid service supports and drops the
 * feed's own pages.
 */
function countUrls(preview: FeedPreview, index: number, linksField: string): number {
  return linksField
    ? (preview.urlCounts?.[index]?.[linksField] ?? 0)
    : (preview.textUrlCounts?.[index] ?? 0);
}

/**
 * Lets the user say which fields of a feed's items hold the title, the link and the hoster links.
 * The feed is read once (nothing is stored) so the choices come from what it really contains, and a
 * live preview shows what the first items would become.
 */
export default function FeedMappingDialog({ feed, open, onOpenChange }: FeedMappingDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [titleField, setTitleField] = useState(feed.mapping?.titleField || "title");
  const [linkField, setLinkField] = useState(feed.mapping?.linkField || "link");
  const [linksField, setLinksField] = useState(feed.mapping?.linksField || "");

  const { data, isLoading, error } = useQuery<FeedPreview>({
    queryKey: ["/api/rss/feeds/preview", feed.id, feed.url],
    enabled: open,
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      const response = await apiRequest("POST", "/api/rss/feeds/preview", { url: feed.url });
      return response.json();
    },
  });

  useEffect(() => {
    if (open) {
      setTitleField(feed.mapping?.titleField || "title");
      setLinkField(feed.mapping?.linkField || "link");
      setLinksField(feed.mapping?.linksField || "");
    }
  }, [open, feed.mapping]);

  const fields = useMemo(() => {
    const names = new Set(data?.fields ?? []);
    // A field saved earlier stays selectable even when the feed no longer shows it.
    for (const name of [titleField, linkField, linksField]) if (name) names.add(name);
    return [...names];
  }, [data, titleField, linkField, linksField]);

  const saveMutation = useMutation({
    mutationFn: async (mapping: RssFeedMapping | null) => {
      await apiRequest("PUT", `/api/rss/feeds/${feed.id}`, { mapping });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/rss/feeds"] });
      toast({ description: "Field mapping saved. It applies from the next refresh." });
    },
    onError: () => toast({ description: "Failed to save the mapping", variant: "destructive" }),
  });

  // Closing is tied to this dialog instance (a per-call callback does not run once it is gone), so
  // a save that finishes after the user moved on never closes another feed's dialog.
  const saveAndClose = (mapping: RssFeedMapping | null) =>
    saveMutation.mutate(mapping, { onSuccess: () => onOpenChange(false) });

  const save = () => {
    const mapping: RssFeedMapping = { titleField, linkField };
    if (linksField) mapping.linksField = linksField;
    saveAndClose(mapping);
  };

  const renderSelect = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: { allowAny?: boolean } = {}
  ) => (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={value || ANY_FIELD}
        onValueChange={(next) => onChange(next === ANY_FIELD ? "" : next)}
      >
        <SelectTrigger id={id} data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.allowAny && <SelectItem value={ANY_FIELD}>Any text field (default)</SelectItem>}
          {fields.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Map fields: {feed.name}</DialogTitle>
          <DialogDescription>
            Choose which field of each feed item is the release title, the page link and, for
            direct-download feeds, where the file-hoster links are.
          </DialogDescription>
        </DialogHeader>

        {isLoading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Reading the feed...
          </div>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            Could not read the feed. Check its URL, then try again.
          </p>
        )}

        {data && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              {renderSelect("mapping-title-field", "Title", titleField, setTitleField)}
              {renderSelect("mapping-link-field", "Link", linkField, setLinkField)}
              {renderSelect("mapping-links-field", "Hoster links", linksField, setLinksField, {
                allowAny: true,
              })}
            </div>

            <div>
              <h3 className="mb-2 text-sm font-medium">
                Preview (first {data.items.length} items)
              </h3>
              {data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">The feed has no items yet.</p>
              ) : (
                <ul className="space-y-2" data-testid="mapping-preview">
                  {data.items.map((item, index) => {
                    const title = item[titleField] || item.title;
                    const link = item[linkField] || item.link;
                    const links = countUrls(data, index, linksField);
                    return (
                      <li
                        key={index}
                        className="rounded-md border p-2 text-sm"
                        data-testid={`mapping-preview-item-${index}`}
                      >
                        <div className={title ? "font-medium" : "text-destructive"}>
                          {title || "No title: this item would be skipped"}
                        </div>
                        <div
                          className={
                            link
                              ? "truncate text-xs text-muted-foreground"
                              : "text-xs text-destructive"
                          }
                        >
                          {link || "No link: this item would be skipped"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {links} URL{links === 1 ? "" : "s"} in the links field
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="ghost"
            onClick={() => saveAndClose(null)}
            disabled={saveMutation.isPending}
          >
            Reset to default
          </Button>
          <Button onClick={save} disabled={!data || saveMutation.isPending}>
            Save mapping
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import { Plus, Trash } from "lucide-react";
import { normalizeHosterName } from "@shared/downloader-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface HosterCapsEditorProps {
  /** Hoster domain -> gigabytes per day. */
  caps: Record<string, number>;
  onChange: (caps: Record<string, number>) => void;
}

/**
 * A daily traffic limit per file hoster for a debrid downloader. Once a hoster's limit is used up
 * for the day (UTC), its links wait for the next day or go to another debrid service.
 */
export default function HosterCapsEditor({ caps, onChange }: HosterCapsEditorProps) {
  const [host, setHost] = useState("");
  const [gigabytes, setGigabytes] = useState("");

  const normalized = normalizeHosterName(host);
  const amount = Number(gigabytes);
  const canAdd = normalized.includes(".") && Number.isFinite(amount) && amount > 0;

  const add = () => {
    if (!canAdd) return;
    onChange({ ...caps, [normalized]: amount });
    setHost("");
    setGigabytes("");
  };

  const entries = Object.entries(caps);

  return (
    <fieldset className="space-y-3 rounded-lg border p-3" data-testid="hoster-caps">
      <legend className="px-1 text-sm font-medium">Daily traffic caps per hoster</legend>
      <p className="text-xs text-muted-foreground">
        Optional. Questarr counts what it fetches from each hoster per day (UTC). When a cap is used
        up, links from that hoster wait for the next day, or go to another debrid service if you
        have one.
      </p>
      {entries.length > 0 && (
        <ul className="space-y-2">
          {entries.map(([name, value]) => (
            <li key={name} className="flex items-center gap-2 text-sm">
              <span className="flex-1 font-mono">{name}</span>
              <span>{value} GB/day</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove the cap for ${name}`}
                onClick={() => {
                  const { [name]: _removed, ...rest } = caps;
                  onChange(rest);
                }}
              >
                <Trash className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[10rem] flex-1 space-y-1">
          <Label htmlFor="hoster-cap-host" className="text-xs">
            Hoster domain
          </Label>
          <Input
            id="hoster-cap-host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder="rapidgator.net"
            data-testid="input-hoster-cap-host"
          />
        </div>
        <div className="w-28 space-y-1">
          <Label htmlFor="hoster-cap-gb" className="text-xs">
            GB per day
          </Label>
          <Input
            id="hoster-cap-gb"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={gigabytes}
            onChange={(e) => setGigabytes(e.target.value)}
            data-testid="input-hoster-cap-gb"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={add}
          disabled={!canAdd}
          data-testid="button-add-hoster-cap"
        >
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Add cap
        </Button>
      </div>
    </fieldset>
  );
}

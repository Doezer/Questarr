import { useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMinutes } from "@/lib/play-time";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlayBurnUp } from "@shared/play-stats";

const BUCKET_NOUN = { day: "day", week: "week", month: "month" } as const;

/** Axis and tooltip label for a bucket that starts on `iso` (`YYYY-MM-DD`). */
function pointLabel(iso: string, bucket: PlayBurnUp["bucket"]): string {
  const date = new Date(`${iso}T12:00:00Z`);
  return bucket === "month"
    ? date.toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Cumulative play time over the selected range ("burn-up"). */
export default function PlayTimeBurnUp({ burnUp }: Readonly<{ burnUp: PlayBurnUp }>) {
  const data = useMemo(
    () =>
      burnUp.points.map((p) => ({
        label: pointLabel(p.start, burnUp.bucket),
        hours: Math.round((p.cumulativeMinutes / 60) * 100) / 100,
        minutes: p.minutes,
        cumulativeMinutes: p.cumulativeMinutes,
      })),
    [burnUp]
  );
  const total = burnUp.points.at(-1)?.cumulativeMinutes ?? 0;

  return (
    <Card data-testid="play-burnup">
      <CardHeader>
        <CardTitle className="text-lg font-medium">Play time growth</CardTitle>
        <p className="text-xs text-muted-foreground">
          Cumulative hours over the range, per {BUCKET_NOUN[burnUp.bucket]}. Hours imported without
          a date are not included.
        </p>
      </CardHeader>
      <CardContent>
        {total <= 0 ? (
          <p className="text-sm text-muted-foreground">No dated play time in this range.</p>
        ) : (
          <>
            <p className="sr-only">
              Total {formatMinutes(total)} played over {data.length} {BUCKET_NOUN[burnUp.bucket]}
              {data.length === 1 ? "" : "s"}.
            </p>
            <div className="h-[220px]" role="img" aria-label="Cumulative play time chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data} margin={{ left: -16, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                  <XAxis
                    dataKey="label"
                    tickLine={false}
                    axisLine={false}
                    fontSize={12}
                    minTickGap={24}
                  />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
                  <Tooltip
                    formatter={(_value, _name, item) => {
                      const p = item.payload as { minutes: number; cumulativeMinutes: number };
                      return [
                        `${formatMinutes(p.cumulativeMinutes)} (+${formatMinutes(p.minutes)})`,
                        "Total",
                      ];
                    }}
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                    itemStyle={{ color: "hsl(var(--foreground))" }}
                  />
                  <Area
                    type="monotone"
                    dataKey="hours"
                    stroke="#06b6d4"
                    fill="#06b6d4"
                    fillOpacity={0.25}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

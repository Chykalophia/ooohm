import { normalizeHexColor } from "@/lib/color";
import { formatDays } from "@/lib/format";
import { axisTicks, niceCeil } from "./axis";
import { ChartTooltip } from "./chart-tooltip";

/** One month's column: its stacked segments (one per leave type), and last year's total for the tooltip. */
export interface MonthColumn {
  /** Short label under the column, "Jan". */
  label: string;
  /** Full label for the tooltip, "January 2026". */
  title: string;
  segments: { key: string; name: string; color: string; days: number }[];
  total: number;
  /** The same month a year earlier; shown in the tooltip (the running total compares the years). */
  compare: number;
  /** Booked, not yet taken: drawn lighter. */
  ahead: boolean;
}

/**
 * Twelve stacked columns of days off, one per month, coloured by leave type, on a
 * labelled axis with hairline gridlines. Months still ahead are lighter. Decorative for
 * screen readers: the page puts the same numbers in a table.
 *
 * Hovering over a month shows its numbers, the year before's included. The segments keep
 * a 2px gap in the surface colour, so neighbouring types stay apart whatever their colours.
 */
export function MonthColumns({ columns, compareLabel }: { columns: MonthColumn[]; compareLabel: string }) {
  const max = niceCeil(Math.max(0, ...columns.map((c) => c.total)));
  const ticks = axisTicks(max);
  return (
    <div aria-hidden className="space-y-2">
      <div className="flex gap-2">
        <div className="relative w-7 shrink-0 text-right text-xs text-muted tabular-nums">
          {ticks.map((t, i) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}>
              {t}
            </span>
          ))}
        </div>
        <div className="relative h-48 flex-1">
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 h-px bg-border" style={{ bottom: `${(t / max) * 100}%` }} />
          ))}
          <div className="absolute inset-0 grid grid-cols-12 gap-1 sm:gap-2">
            {columns.map((c, i) => (
              <div key={c.label} className="group relative flex h-full items-end justify-center">
                <div
                  className={`relative flex w-full max-w-6 flex-col-reverse gap-[2px] ${c.ahead ? "opacity-55" : ""}`}
                  style={{ height: `${(c.total / max) * 100}%` }}
                >
                  {c.segments.map((s, j) => (
                    <div
                      key={s.key}
                      className={j === c.segments.length - 1 ? "rounded-t-[4px]" : ""}
                      style={{ flexGrow: s.days, flexBasis: 0, minHeight: 2, backgroundColor: normalizeHexColor(s.color) }}
                    />
                  ))}
                </div>
                <ChartTooltip align={i < 2 ? "start" : i > columns.length - 3 ? "end" : "center"}>
                  <p className="font-medium">{c.title}</p>
                  {c.segments.map((s) => (
                    <p key={s.key} className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: normalizeHexColor(s.color) }} />
                      {s.name}: {formatDays(s.days)}
                    </p>
                  ))}
                  <p>{c.total === 0 ? "No time off" : `${formatDays(c.total)} in all${c.ahead ? ", booked ahead" : ""}`}</p>
                  <p className="text-muted">
                    {compareLabel}: {formatDays(c.compare)}
                  </p>
                </ChartTooltip>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <div className="w-7 shrink-0" />
        <div className="grid flex-1 grid-cols-12 gap-1 text-center text-xs text-muted sm:gap-2">
          {columns.map((c) => (
            <span key={c.label}>
              <span className="sm:hidden">{c.label.slice(0, 1)}</span>
              <span className="hidden sm:inline">{c.label}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

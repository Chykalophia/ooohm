import { normalizeHexColor } from "@/lib/color";

/** One row of a {@link BarList}. */
export interface BarListItem {
  key: string;
  label: React.ReactNode;
  value: number;
  /** The value as read, e.g. "12 days". */
  valueLabel: string;
  /** A short second line, e.g. "3 requests". */
  detail?: string;
  /** A leave type's colour; the accent when omitted. */
  color?: string;
}

/**
 * A ranked list with a thin bar under each label, scaled to the largest value, and the
 * row's second figure (its detail) under the bar, so a long label keeps the line. Each
 * row's text states its value, so the bar only adds the shape: it is hidden from screen
 * readers and the list reads as plain text.
 */
export function BarList({ items, label }: { items: BarListItem[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="space-y-3">
      {items.map((item) => (
        <li key={item.key} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-x-3 text-sm">
            <span className="min-w-0 truncate" title={typeof item.label === "string" ? item.label : undefined}>
              {item.label}
            </span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{item.valueLabel}</span>
          </div>
          <div aria-hidden className="h-1.5 rounded-full bg-border/50">
            <div
              className={`h-full rounded-full ${item.color ? "" : "bg-accent"}`}
              style={{ width: `${(item.value / max) * 100}%`, backgroundColor: item.color ? normalizeHexColor(item.color) : undefined }}
            />
          </div>
          {item.detail && <p className="text-xs text-muted">{item.detail}</p>}
        </li>
      ))}
    </ul>
  );
}

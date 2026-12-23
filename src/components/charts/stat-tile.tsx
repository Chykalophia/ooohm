import { cx, surface } from "@/components/ui/styles";

/**
 * One headline number with what it counts: its label, the number with an optional unit
 * beside it in smaller type ("12" hours), and an optional line of context under it. The
 * number never wraps, so tiles in a row keep one height.
 */
export function StatTile({ label, value, unit, detail }: { label: string; value: React.ReactNode; unit?: string; detail?: React.ReactNode }) {
  return (
    <div className={cx(surface, "flex flex-col gap-1 p-4")}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-3xl font-semibold tracking-tight">{value}</span>
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </dd>
      {detail != null && detail !== false && <dd className="text-xs text-muted">{detail}</dd>}
    </div>
  );
}

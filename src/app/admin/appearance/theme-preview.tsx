import { type ThemeKey } from "@/modules/organisation/domain";

/** Leave colours for the previews, as a typical company sets them up. */
export const SAMPLE_LEAVE = [
  ["Vacation", "#4f7cc9"],
  ["Sick", "#cc8429"],
  ["Personal", "#8a69c1"],
] as const;

/**
 * A small, real rendering of a theme: the same tokens the app uses, scoped to this box
 * by `data-ui`, so each option shows its own colours, type and corners.
 */
export function ThemePreview({ theme }: { theme: ThemeKey }) {
  return (
    <span data-ui={theme} aria-hidden className="block rounded-xl p-3">
      <span className="block space-y-2 rounded-2xl border border-border bg-surface p-3">
        <span className="block text-sm font-semibold" style={{ fontFamily: "var(--display-font)" }}>
          Request time off
        </span>
        <span className="flex flex-wrap gap-1.5">
          {SAMPLE_LEAVE.map(([name, color]) => (
            <span key={name} className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
              {name}
            </span>
          ))}
        </span>
        <span className="block text-[11px] text-muted">3 working days · 8.5 left after</span>
        <span className="flex items-center gap-2">
          <span className="rounded-(--button-radius) bg-accent px-3 py-1 text-xs font-medium text-accent-foreground shadow-(--button-shadow)">
            Send to Jonas
          </span>
          <span className="text-xs font-medium text-accent-ink">Cancel</span>
        </span>
      </span>
    </span>
  );
}

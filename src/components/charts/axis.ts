/**
 * A round top for a chart's axis, at or a little above `n`: a multiple of half its power
 * of ten, even, so the middle tick is a whole number too (4 for an empty chart).
 */
export function niceCeil(n: number): number {
  if (n <= 0) return 4;
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(n)) / 2);
  const top = Math.ceil(n / unit) * unit;
  return top % 2 === 0 ? top : top + unit;
}

/** The three labelled values of an axis that tops out at `max`: the top, the middle and zero. */
export function axisTicks(max: number): number[] {
  return [max, max / 2, 0];
}

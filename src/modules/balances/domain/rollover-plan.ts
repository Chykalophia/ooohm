/** What the year rollover found for one person and one leave type, to decide what (if anything) to write. */
export interface TypeRolloverFacts {
  /** Days to carry into the next year (`AllowancePolicy.carryover`), or `null` when nothing carries. */
  carry: number | null;
  /** The person's allowance row for the next year, if one exists. */
  existing: { id: string; carriedOverDays: number } | null;
  /** The type's default allowance for this person (allowance rules applied), or `null` for a type without one. */
  defaultAllowanceDays: number | null;
  /** `days` of the person's latest row for the closing year or earlier; only read for a type without a default. */
  latestDays: number | null;
}

/** What to write for one type: nothing, set the carried-over days of an existing row, or create next year's row. */
export type TypeRolloverAction =
  | { kind: "none" }
  | { kind: "set_carry"; rowId: string; carry: number }
  | { kind: "create"; days: number; carry: number; reason: "carryover" | "allowance_created" };

/**
 * The rollover decision for one person and type, as a pure function so running it twice can be
 * shown to change nothing:
 *
 * - A row for next year exists: only its carried-over days can change, and only when something
 *   carries and it differs (a second run finds it equal and does nothing).
 * - No row, and the type has a default and nothing carries: nothing to write, the default
 *   already covers next year.
 * - No row otherwise: next year's row is created with the default (or, for a type without a
 *   default, the person's latest allowance copied forward) and the carry. A person who never
 *   had a row for a type without a default gets none.
 */
export function planTypeRollover(facts: TypeRolloverFacts): TypeRolloverAction {
  const { carry, existing, defaultAllowanceDays, latestDays } = facts;
  if (existing) {
    if (carry === null || existing.carriedOverDays === carry) return { kind: "none" };
    return { kind: "set_carry", rowId: existing.id, carry };
  }
  if (!carry && defaultAllowanceDays !== null) return { kind: "none" };
  const days = defaultAllowanceDays ?? latestDays;
  if (days === null) return { kind: "none" };
  return { kind: "create", days, carry: carry ?? 0, reason: carry ? "carryover" : "allowance_created" };
}

/**
 * What the balances module needs from storage, as plain values (an `allowances` row never
 * leaves infrastructure). `infrastructure/drizzle-allowance-store.ts` is the Drizzle
 * implementation; `tests/support/in-memory-allowance-store.ts` is the fake. Both pass
 * `tests/support/allowance-store.contract.ts`.
 */
export interface StoredAllowance {
  readonly id: string;
  readonly userId: string;
  readonly leaveTypeId: string;
  readonly year: number;
  readonly days: number;
  readonly carriedOverDays: number;
  readonly adjustmentDays: number;
}

export type NewStoredAllowance = Pick<StoredAllowance, "userId" | "leaveTypeId" | "year" | "days"> &
  Partial<Pick<StoredAllowance, "carriedOverDays" | "adjustmentDays">>;

/** A person's default yearly allowance of a leave type: their allowance rule's, else the type's own (`null`: no default). */
export type AllowanceDefaults = (userId: string, leaveType: { id: string; defaultAllowanceDays: number | null }) => number | null;

/** Approved and pending days of one person, leave type and year, summed from the stored per-year splits. */
export interface BookedAllowanceDays {
  readonly userId: string;
  readonly leaveTypeId: string;
  readonly year: number;
  readonly approved: number;
  readonly pending: number;
}

export interface AllowanceStore {
  /** Creates the rows that do not exist yet (same person, type and year); existing rows are untouched. Returns only the created ones. */
  insertMissing(rows: readonly NewStoredAllowance[]): Promise<StoredAllowance[]>;
  find(where: { userId: string; leaveTypeId: string; year: number }): Promise<StoredAllowance | undefined>;
  /**
   * The rows of `userIds` for `years`, plus each person-and-type's latest row of an earlier
   * year (what a type without a default inherits). Optionally only some leave types.
   */
  list(scope: { userIds: readonly string[]; years: readonly number[]; leaveTypeIds?: readonly string[] | undefined }): Promise<StoredAllowance[]>;
  setCarriedOverDays(id: string, carriedOverDays: number): Promise<StoredAllowance>;
  /** An admin's override: sets `days` and `adjustmentDays`, keeping an existing row's carried-over days (a new row starts at 0). */
  writeOverride(values: { userId: string; leaveTypeId: string; year: number; days: number; adjustmentDays: number }): Promise<StoredAllowance>;
  /**
   * The company's member, held under their member lock (the one submit takes) until the unit
   * of work ends. A deleted person, or someone of another company, reads as `undefined`.
   */
  lockMember(companyId: string, userId: string): Promise<{ id: string; isActive: boolean } | undefined>;
  /** The defaults of `userIds`: the company's allowance rules for where each of them sits. */
  allowanceDefaults(companyId: string, userIds: readonly string[]): Promise<AllowanceDefaults>;
  /**
   * Approved and pending days of `userIds` in `years`; combinations with nothing booked are
   * absent. Optionally only some leave types.
   */
  bookedDays(scope: { userIds: readonly string[]; years: readonly number[]; leaveTypeIds?: readonly string[] | undefined }): Promise<BookedAllowanceDays[]>;
}

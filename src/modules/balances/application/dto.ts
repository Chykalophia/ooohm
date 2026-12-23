import "server-only";
/** What the balances use cases hand to other code: plain values, never a table row (ADR-0009). */

/** An allowance rule: the yearly days of one leave type for a department, a level, or both. */
export interface AllowanceRuleDto {
  id: string;
  leaveTypeId: string;
  departmentId: string | null;
  levelId: string | null;
  days: number;
}

/** Which balances to read: people, years and optionally leave types. */
export interface BalanceScopeDto {
  userIds: readonly string[];
  years: readonly number[];
  /** Limit to these leave types; all types when omitted. */
  leaveTypeIds?: readonly string[] | undefined;
}

/** Key identifying a person's allowance for one leave type and year. */
export interface AllowanceLookupDto {
  userId: string;
  leaveTypeId: string;
  year: number;
}

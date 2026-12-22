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

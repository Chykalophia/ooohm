import "server-only";
import type { AllowancePolicy, LeaveTypeAllowanceSettings } from "@/modules/balances/domain/allowance-policy";
import { planTypeRollover } from "@/modules/balances/domain/rollover-plan";
import type { AllowanceStore, StoredAllowance } from "@/modules/balances/ports";
import type { balanceInputs } from "@/modules/balances/application/balances";
import type { BalanceChangeReason } from "@/domain/events";

export type LeaveTypeForRollover = LeaveTypeAllowanceSettings & { id: string };

/** What {@link rollType} asks of the world: the allowance rows, and where to record a change. */
export interface RollTypeWorld {
  store: AllowanceStore;
  /** Writes the audit row and event for one row the rollover created or changed. */
  record(change: { reason: BalanceChangeReason; before: StoredAllowance | null; after: StoredAllowance }): Promise<void>;
}

/** The facts of the person's rollover that every type shares. */
export interface RollTypeJob {
  policy: AllowancePolicy;
  closingYear: number;
}

export type RollTypeScope = {
  memberId: string;
  leaveType: LeaveTypeForRollover & { defaultAllowanceDays: number | null };
  carryIds: ReadonlySet<string>;
  inputs: ReturnType<typeof balanceInputs>;
  nextYear: number;
};

/** Rolls one leave type for one person into next year; says what it wrote, if anything. */
export async function rollType(
  world: RollTypeWorld,
  job: RollTypeJob,
  scope: RollTypeScope,
): Promise<"carried" | "created" | null> {
  const { memberId, leaveType, carryIds, inputs, nextYear } = scope;
  const carry = carryIds.has(leaveType.id)
    ? job.policy.carryover(leaveType, inputs.balance(job.policy, leaveType, memberId, job.closingYear))
    : null;
  const existing = inputs.allowanceRow(memberId, leaveType.id, nextYear);
  const action = planTypeRollover({
    carry,
    existing: existing ? { id: existing.id, carriedOverDays: existing.carriedOverDays } : null,
    defaultAllowanceDays: leaveType.defaultAllowanceDays,
    // Without a default, the person's latest row is copied forward, carry or not, so next year
    // has a row of its own that an admin can see and edit.
    latestDays: leaveType.defaultAllowanceDays === null ? (inputs.latestRow(memberId, leaveType.id, job.closingYear)?.days ?? null) : null,
  });
  if (action.kind === "set_carry" && existing) {
    const after = await world.store.setCarriedOverDays(action.rowId, action.carry);
    await world.record({ reason: "carryover", before: existing, after });
    return "carried";
  }
  if (action.kind !== "create") return null;
  const [after] = await world.store.insertMissing([
    { userId: memberId, leaveTypeId: leaveType.id, year: nextYear, days: action.days, carriedOverDays: action.carry },
  ]);
  if (!after) return null;
  await world.record({ reason: action.reason, before: null, after });
  return action.reason === "carryover" ? "carried" : "created";
}

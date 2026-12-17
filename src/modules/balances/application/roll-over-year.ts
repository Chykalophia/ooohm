import "server-only";
import type { AllowancePolicy, LeaveTypeAllowanceSettings } from "@/modules/balances/domain/allowance-policy";
import { planTypeRollover } from "@/modules/balances/domain/rollover-plan";
import type { AllowanceStore, StoredAllowance } from "@/modules/balances/ports";
import { balanceInputs } from "@/modules/balances/application/balances";
import type { BalanceChangeReason } from "@/domain/events";
import { yearInTimeZone } from "@/lib/dates";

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

/** One person's rollover: the facts {@link rollMember} works from. */
export interface RollMemberJob extends RollTypeJob {
  companyId: string;
  timezone: string;
  memberId: string;
  memberCreatedAt: Date;
  /** Active types that count against allowance. */
  types: readonly LeaveTypeForRollover[];
  /** Whether to create current-year rows from defaults (the nightly run does; a re-carry does not). */
  createDefaults: boolean;
  currentYear: number;
}

/**
 * Rolls one person over, under their member lock (the same lock submit takes), so a request
 * submitted meanwhile is either fully counted or not at all. Every read and write goes through
 * `world.store`; the caller runs it inside one transaction.
 */
export async function rollMember(world: RollTypeWorld, job: RollMemberJob): Promise<{ carried: number; created: number }> {
  const member = await world.store.lockMember(job.companyId, job.memberId);
  if (!member?.isActive) return { carried: 0, created: 0 };
  const nextYear = job.closingYear + 1;
  let carried = 0;
  let created = 0;

  // The member's own defaults (allowance rules for their department and level), read
  // under their lock so a move between departments is either fully seen or not at all.
  const defaults = await world.store.allowanceDefaults(job.companyId, [member.id]);
  const own = job.types.map((t) => ({ ...t, defaultAllowanceDays: defaults(member.id, t) }));
  const noDefaultTypes = own.filter((t) => t.defaultAllowanceDays === null);
  const defaultTypes = job.createDefaults
    ? own.flatMap((t) => (t.defaultAllowanceDays !== null ? [{ ...t, defaultAllowanceDays: t.defaultAllowanceDays }] : []))
    : [];
  // Someone who joined after the closing year had no balance in it, so carries nothing.
  const carryTypes = yearInTimeZone(job.timezone, job.memberCreatedAt) <= job.closingYear ? own.filter((t) => t.carryoverEnabled) : [];
  const carryIds = new Set(carryTypes.map((t) => t.id));
  const types = [...carryTypes, ...noDefaultTypes.filter((t) => !carryIds.has(t.id))];
  if (types.length > 0) {
    const allowanceRows = await world.store.list({
      userIds: [member.id],
      years: [job.closingYear, nextYear],
      leaveTypeIds: types.map((t) => t.id),
    });
    const bookedRows = await world.store.bookedDays({ userIds: [member.id], years: [job.closingYear], leaveTypeIds: [...carryIds] });
    const inputs = balanceInputs(allowanceRows, bookedRows, defaults);
    for (const leaveType of types) {
      const outcome = await rollType(world, job, { memberId: member.id, leaveType, carryIds, inputs, nextYear });
      if (outcome === "carried") carried++;
      else if (outcome === "created") created++;
    }
  }

  const createdRows = await world.store.insertMissing(
    defaultTypes.map((t) => ({ userId: member.id, leaveTypeId: t.id, year: job.currentYear, days: t.defaultAllowanceDays })),
  );
  for (const after of createdRows) await world.record({ reason: "allowance_created", before: null, after });
  return { carried, created: created + createdRows.length };
}

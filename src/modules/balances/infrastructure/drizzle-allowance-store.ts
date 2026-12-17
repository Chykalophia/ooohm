import "server-only";
import type { Executor, Transaction } from "@/db/types";
import { defaultAllowanceFor } from "@/modules/balances/domain/allowance-rules";
import type { AllowanceStore, StoredAllowance } from "@/modules/balances/ports";
import { lockMember } from "@/modules/people/read-model";
import { listAllowanceRules, listPlacements } from "./drizzle-allowance-rules.repository";
import {
  type AllowanceRow,
  findAllowance,
  insertMissingAllowances,
  listAllowances,
  setCarriedOverDays,
  sumBookedDays,
  writeAllowanceOverride,
} from "./drizzle-balances.repository";

const NOWHERE = { departmentId: null, levelId: null } as const;

function toStored(row: AllowanceRow): StoredAllowance {
  return {
    id: row.id,
    userId: row.userId,
    leaveTypeId: row.leaveTypeId,
    year: row.year,
    days: row.days,
    carriedOverDays: row.carriedOverDays,
    adjustmentDays: row.adjustmentDays,
  };
}

/** The port over today's queries, on `ex` (the rollover and the edits pass their transaction; tests pass the database). */
export function createDrizzleAllowanceStore(ex: Executor): AllowanceStore {
  return {
    async insertMissing(rows) {
      return (await insertMissingAllowances(ex, rows)).map(toStored);
    },
    async find(where) {
      const row = await findAllowance(ex, where);
      return row ? toStored(row) : undefined;
    },
    async list(scope) {
      return (await listAllowances(ex, scope)).map(toStored);
    },
    async setCarriedOverDays(id, carriedOverDays) {
      return toStored(await setCarriedOverDays(ex, id, carriedOverDays));
    },
    async writeOverride(values) {
      return toStored(await writeAllowanceOverride(ex, values));
    },
    async lockMember(companyId, userId) {
      // A lock lasts until its transaction ends. On the pool it would be released at once and
      // guard nothing, so a store built on the pool refuses rather than pretend to lock.
      if (!("rollback" in ex)) throw new Error("lockMember needs a store built on a transaction");
      const row = await lockMember(ex as Transaction, companyId, userId);
      return row ? { id: row.id, isActive: row.isActive } : undefined;
    },
    async allowanceDefaults(companyId, userIds) {
      const rules = await listAllowanceRules(ex, companyId);
      if (rules.length === 0) return (_userId, leaveType) => leaveType.defaultAllowanceDays;
      const placements = await listPlacements(ex, companyId, userIds);
      return (userId, leaveType) => defaultAllowanceFor(leaveType, placements.get(userId) ?? NOWHERE, rules);
    },
    async bookedDays(scope) {
      return (await sumBookedDays(ex, scope)).map((r) => ({ userId: r.userId, leaveTypeId: r.leaveTypeId, year: r.year, approved: r.approved, pending: r.pending }));
    },
  };
}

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

/**
 * The port over today's queries, on `ex`. The rollover and the edits pass their transaction;
 * a store on the pool (the balance reads, tests) can only read. A write or a lock on the pool
 * throws instead: an allowance change must commit with its audit row, and a lock would be
 * released at once and guard nothing.
 */
export function createDrizzleAllowanceStore(ex: Executor): AllowanceStore {
  const tx = "rollback" in ex ? (ex as Transaction) : null;
  const transaction = (what: string): Transaction => {
    if (!tx) throw new Error(`${what} needs a store built on a transaction`);
    return tx;
  };
  return {
    async insertMissing(rows) {
      return (await insertMissingAllowances(transaction("insertMissing"), rows)).map(toStored);
    },
    async find(where) {
      const row = await findAllowance(ex, where);
      return row ? toStored(row) : undefined;
    },
    async list(scope) {
      return (await listAllowances(ex, scope)).map(toStored);
    },
    async setCarriedOverDays(id, carriedOverDays) {
      return toStored(await setCarriedOverDays(transaction("setCarriedOverDays"), id, carriedOverDays));
    },
    async writeOverride(values) {
      return toStored(await writeAllowanceOverride(transaction("writeOverride"), values));
    },
    async lockMember(companyId, userId) {
      const row = await lockMember(transaction("lockMember"), companyId, userId);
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

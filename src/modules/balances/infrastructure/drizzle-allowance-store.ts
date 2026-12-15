import "server-only";
import type { Executor } from "@/db/types";
import type { AllowanceStore, StoredAllowance } from "@/modules/balances/ports";
import {
  type AllowanceRow,
  findAllowance,
  insertMissingAllowances,
  listAllowances,
  setCarriedOverDays,
  writeAllowanceOverride,
} from "./drizzle-balances.repository";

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
  };
}

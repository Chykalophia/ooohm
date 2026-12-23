import "server-only";
import type { Executor, Transaction } from "@/db/types";
import type { YearDays } from "@/modules/leave/domain";
import { findAllowanceRule as findAllowanceRuleQuery } from "@/modules/balances/infrastructure/drizzle-allowance-rules.repository";
import {
  findAllowance as findAllowanceQuery,
  insertRequestDays as insertRequestDaysQuery,
  listAllowances as listAllowancesQuery,
  listRequestDays as listRequestDaysQuery,
  replaceRequestDays as replaceRequestDaysQuery,
  sumBookedDays as sumBookedDaysQuery,
} from "@/modules/balances/infrastructure/drizzle-balances.repository";
import type { BookedAllowanceDays, StoredAllowance } from "@/modules/balances/ports";
import type { AllowanceLookupDto, AllowanceRuleDto, BalanceScopeDto } from "./dto";

function toStoredAllowance(row: {
  id: string;
  userId: string;
  leaveTypeId: string;
  year: number;
  days: number;
  carriedOverDays: number;
  adjustmentDays: number;
}): StoredAllowance {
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

function toAllowanceRuleDto(row: {
  id: string;
  leaveTypeId: string;
  departmentId: string | null;
  levelId: string | null;
  days: number;
}): AllowanceRuleDto {
  return {
    id: row.id,
    leaveTypeId: row.leaveTypeId,
    departmentId: row.departmentId,
    levelId: row.levelId,
    days: row.days,
  };
}

export async function findAllowanceRule(ex: Executor, companyId: string, id: string): Promise<AllowanceRuleDto | undefined> {
  const row = await findAllowanceRuleQuery(ex, companyId, id);
  return row ? toAllowanceRuleDto(row) : undefined;
}

export async function findAllowance(ex: Executor, where: AllowanceLookupDto): Promise<StoredAllowance | undefined> {
  const row = await findAllowanceQuery(ex, where);
  return row ? toStoredAllowance(row) : undefined;
}

export function insertRequestDays(tx: Transaction, requestId: string, split: readonly YearDays[]): Promise<void> {
  return insertRequestDaysQuery(tx, requestId, split);
}

export async function listAllowances(ex: Executor, scope: BalanceScopeDto): Promise<StoredAllowance[]> {
  const rows = await listAllowancesQuery(ex, scope);
  return rows.map(toStoredAllowance);
}

export function listRequestDays(ex: Executor, requestIds: readonly string[]): Promise<Map<string, YearDays[]>> {
  return listRequestDaysQuery(ex, requestIds);
}

export function replaceRequestDays(tx: Transaction, requestId: string, split: readonly YearDays[]): Promise<void> {
  return replaceRequestDaysQuery(tx, requestId, split);
}

export async function sumBookedDays(ex: Executor, scope: BalanceScopeDto): Promise<BookedAllowanceDays[]> {
  const rows = await sumBookedDaysQuery(ex, scope);
  return rows.map((row) => ({
    userId: row.userId,
    leaveTypeId: row.leaveTypeId,
    year: row.year,
    approved: row.approved,
    pending: row.pending,
  }));
}

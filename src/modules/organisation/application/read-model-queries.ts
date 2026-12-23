import "server-only";
/**
 * Leaf cross-module organisation queries and writes returning plain DTOs (ADR-0009).
 * Imports only `./dto`, `@/db/types`, and this module's `infrastructure/` repositories so
 * `read-model.ts` stays cycle-free.
 */
import type { Executor, Transaction } from "@/db/types";
import type {
  CompanyDto,
  CompanyPatch,
  DepartmentDto,
  LeaveTypeAllowanceDto,
  LeaveTypeAllowanceWithStatusDto,
  LeaveTypeDto,
  LeaveTypePatch,
  LeaveTypeSummaryDto,
  LevelDto,
  NewDepartmentInput,
  NewLeaveTypeInput,
} from "./dto";
import {
  type CompanyRow,
  findCompany as findCompanyRow,
  lockCompany as lockCompanyRow,
  shareLockCompany as shareLockCompanyRow,
  updateCompany as updateCompanyRow,
} from "@/modules/organisation/infrastructure/drizzle-companies.repository";
import {
  type DepartmentRow,
  clearDepartmentsManagedBy as clearDepartmentsManagedByRows,
  findDepartment as findDepartmentRow,
  findDepartmentLimits as findDepartmentLimitMap,
  findDepartmentManagerIds as findDepartmentManagerIdMap,
  insertDepartment as insertDepartmentRow,
  listDepartments as listDepartmentRows,
  listManagedDepartmentIds as listManagedDepartmentIdRows,
} from "@/modules/organisation/infrastructure/drizzle-departments.repository";
import {
  type LeaveTypeRow,
  findActiveLeaveType as findActiveLeaveTypeRow,
  findLeaveType as findLeaveTypeRow,
  findLeaveTypeByCode as findLeaveTypeByCodeRow,
  findLeaveTypeForAdmin as findLeaveTypeForAdminRow,
  insertLeaveType as insertLeaveTypeRow,
  listActiveLeaveTypesWithAllowance as listActiveLeaveTypeRowsWithAllowance,
  listAllLeaveTypes as listAllLeaveTypeRows,
  listLeaveTypesWithAllowance as listLeaveTypeRowsWithAllowance,
  updateLeaveType as updateLeaveTypeRow,
} from "@/modules/organisation/infrastructure/drizzle-leave-types.repository";
import type { LevelRow } from "@/modules/organisation/infrastructure/drizzle-levels.repository";

export function toCompanyDto(row: CompanyRow): CompanyDto {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    workingDays: [...row.workingDays],
    allowancePolicy: row.allowancePolicy,
    deletionGrace: row.deletionGrace,
    managersSeeDetails: row.managersSeeDetails,
    approvalMode: row.approvalMode,
    colleagueVisibility: row.colleagueVisibility,
    departmentScoping: row.departmentScoping,
    theme: row.theme,
    accentColor: row.accentColor,
    corners: row.corners,
    requestStyle: row.requestStyle,
    layout: row.layout,
    logoSha256: row.logoSha256,
    logoType: row.logoType,
    logoWidth: row.logoWidth,
    logoHeight: row.logoHeight,
  };
}

export function toDepartmentDto(row: DepartmentRow): DepartmentDto {
  return {
    id: row.id,
    name: row.name,
    managerId: row.managerId,
    maxOff: row.maxOff,
  };
}

export function toLeaveTypeDto(row: LeaveTypeRow): LeaveTypeDto {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    color: row.color,
    isPaid: row.isPaid,
    countsAgainstAllowance: row.countsAgainstAllowance,
    defaultAllowanceDays: row.defaultAllowanceDays,
    carryoverEnabled: row.carryoverEnabled,
    carryoverMaxDays: row.carryoverMaxDays,
    sortOrder: row.sortOrder,
    archivedAt: row.archivedAt,
  };
}

function toLeaveTypeSummaryDto(row: LeaveTypeSummaryDto): LeaveTypeSummaryDto {
  return { id: row.id, name: row.name, code: row.code, color: row.color };
}

function toLeaveTypeAllowanceDto(row: LeaveTypeAllowanceDto): LeaveTypeAllowanceDto {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    color: row.color,
    countsAgainstAllowance: row.countsAgainstAllowance,
    defaultAllowanceDays: row.defaultAllowanceDays,
    carryoverEnabled: row.carryoverEnabled,
    carryoverMaxDays: row.carryoverMaxDays,
  };
}

export function toLevelDto(row: LevelRow): LevelDto {
  return { id: row.id, name: row.name };
}

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------

export async function findCompany(ex: Executor, companyId: string): Promise<CompanyDto | undefined> {
  const row = await findCompanyRow(ex, companyId);
  return row ? toCompanyDto(row) : undefined;
}

export async function shareLockCompany(tx: Transaction, companyId: string): Promise<void> {
  await shareLockCompanyRow(tx, companyId);
}

export async function lockCompany(tx: Transaction, companyId: string): Promise<CompanyDto | undefined> {
  const row = await lockCompanyRow(tx, companyId);
  return row ? toCompanyDto(row) : undefined;
}

export async function updateCompany(tx: Transaction, companyId: string, set: CompanyPatch): Promise<CompanyDto> {
  return toCompanyDto(await updateCompanyRow(tx, companyId, set));
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

export async function listDepartments(ex: Executor, companyId: string): Promise<DepartmentDto[]> {
  return (await listDepartmentRows(ex, companyId)).map(toDepartmentDto);
}

export async function findDepartmentManagerIds(
  ex: Executor,
  companyId: string,
  departmentIds: readonly string[],
): Promise<Map<string, string>> {
  return findDepartmentManagerIdMap(ex, companyId, departmentIds);
}

export async function listManagedDepartmentIds(ex: Executor, companyId: string, userId: string): Promise<string[]> {
  return listManagedDepartmentIdRows(ex, companyId, userId);
}

export async function findDepartment(ex: Executor, companyId: string, id: string): Promise<DepartmentDto | undefined> {
  const row = await findDepartmentRow(ex, companyId, id);
  return row ? toDepartmentDto(row) : undefined;
}

export async function insertDepartment(tx: Transaction, values: NewDepartmentInput): Promise<DepartmentDto> {
  return toDepartmentDto(await insertDepartmentRow(tx, values));
}

export async function findDepartmentLimits(
  ex: Executor,
  companyId: string,
  departmentIds: readonly string[],
): Promise<Map<string, number>> {
  return findDepartmentLimitMap(ex, companyId, departmentIds);
}

export async function clearDepartmentsManagedBy(tx: Transaction, companyId: string, userId: string): Promise<DepartmentDto[]> {
  return (await clearDepartmentsManagedByRows(tx, companyId, userId)).map(toDepartmentDto);
}

// ---------------------------------------------------------------------------
// Leave types
// ---------------------------------------------------------------------------

export async function findLeaveType(ex: Executor, companyId: string, id: string): Promise<LeaveTypeSummaryDto | undefined> {
  const row = await findLeaveTypeRow(ex, companyId, id);
  return row ? toLeaveTypeSummaryDto(row) : undefined;
}

export async function findActiveLeaveType(ex: Executor, companyId: string, id: string): Promise<LeaveTypeAllowanceDto | undefined> {
  const row = await findActiveLeaveTypeRow(ex, companyId, id);
  return row ? toLeaveTypeAllowanceDto(row) : undefined;
}

export async function listActiveLeaveTypesWithAllowance(ex: Executor, companyId: string): Promise<LeaveTypeAllowanceDto[]> {
  return (await listActiveLeaveTypeRowsWithAllowance(ex, companyId)).map(toLeaveTypeAllowanceDto);
}

export async function listLeaveTypesWithAllowance(ex: Executor, companyId: string): Promise<LeaveTypeAllowanceWithStatusDto[]> {
  return (await listLeaveTypeRowsWithAllowance(ex, companyId)).map((row) => ({
    ...toLeaveTypeAllowanceDto(row),
    archived: row.archived,
  }));
}

export async function listAllLeaveTypes(ex: Executor, companyId: string): Promise<LeaveTypeDto[]> {
  return (await listAllLeaveTypeRows(ex, companyId)).map(toLeaveTypeDto);
}

export async function findLeaveTypeByCode(ex: Executor, companyId: string, code: string): Promise<LeaveTypeDto | undefined> {
  const row = await findLeaveTypeByCodeRow(ex, companyId, code);
  return row ? toLeaveTypeDto(row) : undefined;
}

export async function findLeaveTypeForAdmin(ex: Executor, companyId: string, id: string): Promise<LeaveTypeDto | undefined> {
  const row = await findLeaveTypeForAdminRow(ex, companyId, id);
  return row ? toLeaveTypeDto(row) : undefined;
}

export async function insertLeaveType(tx: Transaction, values: NewLeaveTypeInput): Promise<LeaveTypeDto> {
  return toLeaveTypeDto(await insertLeaveTypeRow(tx, values));
}

export async function updateLeaveType(
  tx: Transaction,
  companyId: string,
  id: string,
  set: LeaveTypePatch,
): Promise<LeaveTypeDto> {
  return toLeaveTypeDto(await updateLeaveTypeRow(tx, companyId, id, set));
}

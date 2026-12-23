import "server-only";
import type { Transaction } from "@/db/types";
import type { CalendarDate } from "@/domain/calendar-date";
import type { TimeOffSnapshot } from "@/modules/import/domain/timeoff-source";
import {
  insertCompany as insertCompanyQuery,
  lockCompaniesTable as lockCompaniesTableQuery,
} from "@/modules/import/infrastructure/drizzle-imports.repository";
import {
  parseTimeOffDate as parseTimeOffDateImpl,
  parseTimeOffTimestamp as parseTimeOffTimestampImpl,
  readTimeOffSqlite as readTimeOffSqliteImpl,
} from "@/modules/import/infrastructure/timeoff-sqlite-reader";
import type { CreatedCompanyDto, NewCompanyInputDto } from "./dto";

export function lockCompaniesTable(tx: Transaction): Promise<void> {
  return lockCompaniesTableQuery(tx);
}

export async function insertCompany(tx: Transaction, values: NewCompanyInputDto): Promise<CreatedCompanyDto> {
  const row = await insertCompanyQuery(tx, values);
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    workingDays: row.workingDays,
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

export function parseTimeOffTimestamp(value: unknown): string | null {
  return parseTimeOffTimestampImpl(value);
}

export function parseTimeOffDate(value: unknown): CalendarDate | null {
  return parseTimeOffDateImpl(value);
}

export function readTimeOffSqlite(path: string): TimeOffSnapshot {
  return readTimeOffSqliteImpl(path);
}

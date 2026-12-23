import "server-only";
import type { Executor } from "@/db/types";
import type { CalendarDate } from "@/domain/calendar-date";
import {
  activeInRange as activeInRangeQuery,
  findCompanySettings as findCompanySettingsQuery,
  listCompanies as listCompaniesQuery,
  listHolidayDates as listHolidayDatesQuery,
  listHolidays as listHolidaysQuery,
  listPersonLeave as listPersonLeaveQuery,
} from "@/modules/calendar/infrastructure/drizzle-calendar.repository";
import type {
  CalendarCompanyDto,
  CalendarCompanySettingsDto,
  CalendarHolidayDto,
  PersonLeaveEntryDto,
} from "./dto";

export function activeInRange(companyId: string, from: string, to: string): ReturnType<typeof activeInRangeQuery> {
  return activeInRangeQuery(companyId, from, to);
}

export async function findCompanySettings(ex: Executor, companyId: string): Promise<CalendarCompanySettingsDto | undefined> {
  const row = await findCompanySettingsQuery(ex, companyId);
  if (!row) return undefined;
  return {
    timezone: row.timezone,
    workingDays: row.workingDays,
    allowancePolicy: row.allowancePolicy,
    approvalMode: row.approvalMode,
    departmentScoping: row.departmentScoping,
  };
}

export async function listCompanies(ex: Executor): Promise<CalendarCompanyDto[]> {
  const rows = await listCompaniesQuery(ex);
  return rows.map((row) => ({
    id: row.id,
    timezone: row.timezone,
    workingDays: row.workingDays,
    allowancePolicy: row.allowancePolicy,
    approvalMode: row.approvalMode,
    departmentScoping: row.departmentScoping,
  }));
}

export function listHolidayDates(ex: Executor, companyId: string, from: string, to: string): Promise<CalendarDate[]> {
  return listHolidayDatesQuery(ex, companyId, from, to);
}

export async function listHolidays(ex: Executor, companyId: string, from: string, to: string): Promise<CalendarHolidayDto[]> {
  const rows = await listHolidaysQuery(ex, companyId, from, to);
  return rows.map((row) => ({
    date: row.date,
    name: row.name,
  }));
}

export async function listPersonLeave(
  ex: Executor,
  companyId: string,
  userId: string,
  from: string,
  to: string,
): Promise<PersonLeaveEntryDto[]> {
  const rows = await listPersonLeaveQuery(ex, companyId, userId, from, to);
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    status: row.status,
    updatedAt: row.updatedAt,
    leaveTypeName: row.leaveTypeName,
    leaveTypeCode: row.leaveTypeCode,
    leaveTypeColor: row.leaveTypeColor,
    days: row.days,
    note: row.note,
    decisionNote: row.decisionNote,
  }));
}

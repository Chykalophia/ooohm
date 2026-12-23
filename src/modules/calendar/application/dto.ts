import "server-only";
import type { CalendarDate } from "@/domain/calendar-date";
import type { DayPortion, LeaveStatus } from "@/modules/leave/domain";

/** Company settings used by calendar, day counting, rollover and approval rules. */
export interface CalendarCompanySettingsDto {
  timezone: string;
  workingDays: number[];
  allowancePolicy: string;
  approvalMode: string;
  departmentScoping: boolean;
}

/** A company with its calendar settings, for jobs that run across all companies. */
export interface CalendarCompanyDto extends CalendarCompanySettingsDto {
  id: string;
}

/** A company holiday date and name. */
export interface CalendarHolidayDto {
  date: CalendarDate;
  name: string;
}

/** One person's pending or approved leave entry with day count and notes. */
export interface PersonLeaveEntryDto {
  id: string;
  userId: string;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
  status: LeaveStatus;
  updatedAt: Date;
  leaveTypeName: string;
  leaveTypeCode: string;
  leaveTypeColor: string;
  days: number;
  note: string | null;
  decisionNote: string | null;
}

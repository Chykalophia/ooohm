import "server-only";
/** Cross-module holiday reads and idempotent inserts returning DTOs (ADR-0009). */
import type { Executor, Transaction } from "@/db/types";
import type { HolidayDto } from "@/modules/holidays/application/dto";
import { type HolidayRow, insertHolidays, listHolidayRows } from "@/modules/holidays/infrastructure/drizzle-holidays.repository";

const toHolidayDto = (row: HolidayRow): HolidayDto => ({ id: row.id, date: row.date, name: row.name });

/** The company's holidays from `from` to `to` inclusive, by date. */
export async function listHolidaysInRange(ex: Executor, companyId: string, from: string, to: string): Promise<HolidayDto[]> {
  return (await listHolidayRows(ex, companyId, from, to)).map(toHolidayDto);
}

/** Inserts holidays on dates the company has none yet; returns only the ones created. */
export async function insertMissingHolidays(
  tx: Transaction,
  companyId: string,
  rows: readonly { date: string; name: string }[],
): Promise<HolidayDto[]> {
  return (await insertHolidays(tx, companyId, rows)).map(toHolidayDto);
}

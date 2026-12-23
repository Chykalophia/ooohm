import "server-only";
/** Read-only level lookups other use cases (people, allowance rules, the audit log) share. */
import type { Executor } from "@/db/types";
import type { LevelDto } from "./dto";
import { findLevel as findLevelRow, listLevels as listLevelRows } from "@/modules/organisation/infrastructure/drizzle-levels.repository";

/** A level of the company by id, or undefined if missing. */
export async function findLevel(ex: Executor, companyId: string, id: string): Promise<LevelDto | undefined> {
  const row = await findLevelRow(ex, companyId, id);
  return row ? { id: row.id, name: row.name } : undefined;
}

/** The company's levels by name, ignoring case. */
export async function listLevels(ex: Executor, companyId: string): Promise<LevelDto[]> {
  return (await listLevelRows(ex, companyId)).map((row) => ({ id: row.id, name: row.name }));
}

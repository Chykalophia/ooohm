import "server-only";
import type { Executor, Transaction } from "@/db/types";
import type { ChangeSource } from "@/domain/change-source";
import { countRecentActions as countRecentActionsQuery } from "@/modules/audit/infrastructure/drizzle-audit-log.repository";
import {
  recordAuditOnly as recordAuditOnlyQuery,
  recordChange as recordChangeQuery,
  sourceColumns as sourceColumnsQuery,
  wroteOutboxEvents as wroteOutboxEventsQuery,
} from "@/modules/audit/infrastructure/drizzle-change-log.repository";
import type {
  AuditChangeRecord,
  AuditOnlyRecord,
  AuditSourceColumns,
  RecentActionsWhere,
} from "./dto";

export function countRecentActions(ex: Executor, where: RecentActionsWhere, minutes: number): Promise<number> {
  return countRecentActionsQuery(ex, where, minutes);
}

export function sourceColumns(source: ChangeSource): AuditSourceColumns {
  return sourceColumnsQuery(source);
}

export function recordChange(tx: Transaction, change: AuditChangeRecord): Promise<void> {
  return recordChangeQuery(tx, change);
}

export function recordAuditOnly(tx: Transaction, change: AuditOnlyRecord): Promise<void> {
  return recordAuditOnlyQuery(tx, change);
}

export function wroteOutboxEvents(tx: Transaction): boolean {
  return wroteOutboxEventsQuery(tx);
}

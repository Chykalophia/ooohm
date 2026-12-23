import "server-only";
import type { ChangeSource } from "@/domain/change-source";
import type { AuditEntry, OutboxEvent } from "@/modules/audit/ports";

export type { AuditEntry, OutboxEvent };

/** The `audit_log` columns that record a change's source. */
export interface AuditSourceColumns {
  actorKind: "user" | "api_key" | "system";
  actorId: string | null;
  apiKeyId: string | null;
  actorVia: string | null;
  actorProcess: string | null;
  actorRequestedBy: string | null;
}

/** Filter for counting recent audit rows written by one actor. */
export interface RecentActionsWhere {
  companyId: string;
  actorId: string;
  actions: readonly string[];
  via?: string | null;
  subjectUserId?: string;
}

/** One state change to record in both the audit log and the outbox. */
export interface AuditChangeRecord {
  source: ChangeSource;
  audit: AuditEntry;
  event: OutboxEvent;
}

/** One action to record in the audit log only, with no outbox event. */
export interface AuditOnlyRecord {
  source: ChangeSource;
  audit: AuditEntry;
}

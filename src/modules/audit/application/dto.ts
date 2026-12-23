import "server-only";
import type { ChangeSource } from "@/domain/change-source";

/** One `audit_log` row: which entity changed, and its state before and after. Who or what changed it is the change's `source`. */
export interface AuditEntry {
  companyId: string;
  /** Dotted verb, e.g. `leave_request.approved`. */
  action: string;
  entityType: string;
  entityId: string;
  /** The person the change is about (a request's requester, an allowance's owner, an edited person), if any. */
  subjectUserId: string | null;
  before: unknown;
  after: unknown;
}

/** One `events_outbox` row for webhooks and adapters to deliver. */
export interface OutboxEvent {
  companyId: string;
  /** Public event name, e.g. `leave.approved`. */
  type: string;
  /** The payload documented for `type`; `actorId` and `actor` are added from the change's source. */
  payload: object;
}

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

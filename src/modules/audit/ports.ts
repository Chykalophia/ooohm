/** Shared write contracts for the audit log and events outbox (authoritative for both application and infrastructure). */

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

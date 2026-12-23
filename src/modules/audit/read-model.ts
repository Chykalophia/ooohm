import "server-only";
/** Reads and guarded writes other modules call directly (a leaf entry: no use case, so no cycles). */
export type { AuditEntry } from "./application/dto";
export {
  countRecentActions,
  recordAuditOnly,
  recordChange,
  sourceColumns,
  wroteOutboxEvents,
} from "./application/read-model-dto";

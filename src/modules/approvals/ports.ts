import type { ApprovalContext } from "@/modules/approvals/domain";
import type { RoutingRequester } from "@/modules/leave/ports";

/**
 * Everything the approval rule needs to route one requester, read fresh: their manager, their
 * department's manager and the company's active admins. `loadApprovalContext` is the one
 * place that reads it (AGENTS.md); the Drizzle reader wraps it, and tests use an in-memory
 * reader that passes the same contract (`tests/support/approval-context-reader.contract.ts`).
 */
export interface ApprovalContextReader {
  load(requester: RoutingRequester): Promise<ApprovalContext>;
}

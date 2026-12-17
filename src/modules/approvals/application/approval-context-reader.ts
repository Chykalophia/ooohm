import "server-only";
import type { Executor } from "@/db/types";
import { loadApprovalContext } from "@/modules/approvals/application/approval-routing";
import type { ApprovalContextReader } from "@/modules/approvals/ports";

/** The reader over today's queries, for `companyId`, on `ex` (the pool or an open transaction). */
export function createDrizzleApprovalContextReader(ex: Executor, companyId: string): ApprovalContextReader {
  return { load: (requester) => loadApprovalContext(ex, companyId, requester) };
}

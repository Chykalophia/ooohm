import { DomainError } from "@/domain/errors";
import type { ApprovalRouter, RoutingRequester } from "@/modules/leave/ports";
import { type ApprovalRule, reassignApprover } from "@/modules/approvals/domain";
import type { ApprovalContextReader } from "@/modules/approvals/ports";
import { fromDomainError, ok } from "@/shared/lib/result";

/**
 * Leave's {@link ApprovalRouter} over a context reader and the company's approval rule
 * (`approvalRuleFor(mode)`): the rule decides, the reader supplies who is who.
 */
export function createApprovalRouter(reader: ApprovalContextReader, rule: ApprovalRule): ApprovalRouter {
  return {
    async route(requester) {
      const context = await reader.load(requester);
      try {
        return ok(rule.resolve(context));
      } catch (error) {
        if (error instanceof DomainError) return fromDomainError(error);
        throw error;
      }
    },
  };
}

/**
 * Who should decide an already-submitted pending request now (the rule minus
 * self-approval; `null` when nobody can), for re-routing after an admin change.
 */
export async function currentApprover(reader: ApprovalContextReader, rule: ApprovalRule, requester: RoutingRequester): Promise<string | null> {
  return reassignApprover(rule, await reader.load(requester));
}


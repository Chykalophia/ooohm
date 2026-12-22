import "server-only";
import { type Actor, toActor } from "@/domain/actor";
import { byUser, CHANGE_PROCESSES } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import { isUuid } from "@/domain/ids";
import { verifyApproveToken } from "@/lib/email-link-token";
import type { ServiceContext } from "@/server/context";
import { findRequestForReview } from "@/modules/leave/read-model";
import { findActorById } from "@/modules/people/read-model";
import { decideLeaveRequest } from "@/modules/approvals/application/approvals";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";
export { approveLinkFor } from "@/modules/approvals/application/approve-link";

type Review = NonNullable<Awaited<ReturnType<typeof findRequestForReview>>>;

/**
 * What an approve link leads to:
 * - `invalid`: not a link this app signed, or its request is gone.
 * - `expired`: older than {@link APPROVE_LINK_DAYS} days.
 * - `decided`: the request is no longer pending (decided, cancelled, or approved through
 *   this very link before).
 * - `not_yours`: the person the email went to can no longer decide it (it moved to
 *   another approver, even an admin's, or they were deactivated).
 * - `ready`: pending and theirs to approve.
 * - `approved`: just approved through the link.
 */
export type EmailApproval =
  | { state: "invalid" | "expired" | "not_yours" }
  | { state: "decided"; request: Review }
  | { state: "ready" | "approved"; request: Review };

/** The approver the link names, acting through it, or `null` when they cannot act at all. */
async function linkActor(ctx: ServiceContext, approverId: string): Promise<Actor | null> {
  const person = await findActorById(ctx.db, approverId);
  if (!person?.isActive) return null;
  const actor = toActor(person);
  return actor && { ...actor, source: byUser(actor.id, CHANGE_PROCESSES.emailLink) };
}

/**
 * Checks a link and reads its request: the {@link EmailApproval} to show, and the
 * approver acting through the link when there is one. The link speaks only for the
 * person it was sent to, and only while the request is still theirs: once it moves to
 * someone else the link shows nothing about it, decided or not.
 */
async function resolveLink(ctx: ServiceContext, token: string): Promise<{ approval: EmailApproval; actor?: Actor }> {
  if (!ctx.linkKey) return { approval: { state: "invalid" } };
  const check = verifyApproveToken(ctx.linkKey, token, ctx.now());
  if (!check.ok) return { approval: { state: check.reason } };
  const { requestId, approverId } = check.claims;
  if (!isUuid(requestId)) return { approval: { state: "invalid" } };
  const actor = await linkActor(ctx, approverId);
  if (!actor) return { approval: { state: "not_yours" } };
  const request = await withCompany(ctx, actor.companyId, (c) => findRequestForReview(c.db, actor.companyId, requestId));
  if (!request) return { approval: { state: "invalid" } };
  if (request.approverId !== actor.id) return { approval: { state: "not_yours" } };
  if (request.status !== "pending") return { approval: { state: "decided", request } };
  // The full rule (the approval rule still picks them) runs on approve; this is the cheap part.
  return { approval: { state: "ready", request }, actor };
}

/**
 * Reads what an approve link points at, without changing anything: email scanners
 * open links before people do, so a GET must never decide. Two queries at most.
 */
export async function readEmailApproval(ctx: ServiceContext, token: string): Promise<EmailApproval> {
  return (await resolveLink(ctx, token)).approval;
}

/**
 * Approves the request an approve link names, as the approver it was sent to, through
 * the link: the same {@link decideLeaveRequest} as the Approvals page, with every check
 * it makes plus `assignedTo`, and an audit row and event whose actor reads
 * `via: "email_link"`. Declining needs a reason, so it is never offered here.
 *
 * @returns `ok` with the {@link EmailApproval} to show (a refusal the link can explain,
 *   such as `not_yours` or `decided`, is one of its states), or `err` with any other
 *   failure of the decision (`insufficient_balance`, for one), after it rolled back.
 */
export function approveFromEmail(ctx: ServiceContext, token: string): Promise<ServiceResult<EmailApproval>> {
  return attempt(() => approveThroughLink(ctx, token));
}

async function approveThroughLink(ctx: ServiceContext, token: string): Promise<EmailApproval> {
  const { approval, actor } = await resolveLink(ctx, token);
  if (approval.state !== "ready" || !actor) return approval;
  const decided = await decideLeaveRequest(ctx, actor, { requestId: approval.request.id, decision: "approve", assignedTo: actor.id });
  if (!decided.ok) {
    const { code } = decided.error;
    if (code === "forbidden") return { state: "not_yours" };
    if (code === "invalid_transition" || code === "conflict") {
      const now = await withCompany(ctx, actor.companyId, (c) => findRequestForReview(c.db, actor.companyId, approval.request.id));
      if (!now) return { state: "invalid" };
      return now.approverId === actor.id ? { state: "decided", request: now } : { state: "not_yours" };
    }
    throw new DomainError(code, decided.error.message, decided.error.details);
  }
  return { state: "approved", request: { ...approval.request, status: "approved" } };
}

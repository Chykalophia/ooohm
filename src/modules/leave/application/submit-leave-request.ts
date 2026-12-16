import "server-only";
import type { Actor } from "@/domain/actor";
import { DomainError } from "@/domain/errors";
import type { ApprovalDecision } from "@/modules/approvals/domain";
import { summarize } from "@/modules/audit/recording";
import type { LeaveAssessment, LeaveDraft } from "@/modules/balances";
import { assertTransition } from "@/modules/leave/domain";
import type { NewStoredLeaveRequest, StoredLeaveRequest } from "@/modules/leave/ports";
import type { Notification } from "@/modules/notifications";

/**
 * Most requests one person may submit per {@link SUBMIT_WINDOW_MINUTES}, counting
 * ones since cancelled. Each submit can email an approver, and each cancel of it
 * emails them again, so this also caps how much mail one person can cause.
 */
export const SUBMIT_LIMIT = 10;
export const SUBMIT_WINDOW_MINUTES = 10;

/**
 * What submitting a request asks of the world, one question per method (see
 * `CancelLeavePorts` for the pattern). `submitLeaveRequest` supplies the Drizzle versions
 * inside one transaction, in the order the core calls them; `tests/support/submit-world.ts`
 * supplies a fake. `P` is the requester as the store returns them, handed back to `route`.
 */
export interface SubmitLeavePorts<R extends StoredLeaveRequest, P extends { isActive: boolean }> {
  /**
   * Takes the company lock shared with other submits, exclusive with a holiday or
   * working-days change (which recounts submitted requests).
   */
  shareLockCompany(): Promise<void>;
  /** The requester, held for update until the unit of work ends. */
  lockRequester(): Promise<P | undefined>;
  /** How many requests, in any status, the requester created in the last `minutes`. */
  countRecentRequests(minutes: number): Promise<number>;
  /** Counts the draft's days and checks it against the calendar and the balance (`assessLeaveRequest`). */
  assess(draft: LeaveDraft): Promise<LeaveAssessment>;
  companySettings(): Promise<{ approvalMode: string } | undefined>;
  /** Who decides this requester's request, by the company's approval mode. Throws `no_approver`. */
  route(requester: P, settings: { approvalMode: string }): Promise<ApprovalDecision>;
  /** Stores the request with what it costs per year. */
  insertRequest(request: NewStoredLeaveRequest, charges: LeaveAssessment["charges"]): Promise<R>;
  /** Compare-and-set from `pending`; `undefined` when the request moved meanwhile. */
  setApproved(created: R, decidedAt: Date): Promise<R | undefined>;
  /** Writes the audit row and the `leave.requested` / `leave.approved` event. */
  recordChange(event: "requested" | "approved", before: R | null, after: R): Promise<void>;
  /** Active people only, by id. */
  contacts(ids: readonly (string | null)[]): Promise<Map<string, { id: string; name: string; email: string }>>;
  /** Who else is off on the request's dates, as `readerId` may see them; `null` when nobody. */
  alsoOffLine(request: R, readerId: string): Promise<string | null>;
  /** The signed one-click approve link for `approverId`, or `null` when links are off. */
  approveLink(requestId: string, approverId: string): string | null;
}

type Env = { actor: Actor; now: Date; appUrl: string };
type StorePorts<R extends StoredLeaveRequest> = Omit<SubmitLeavePorts<R, { isActive: boolean }>, "lockRequester" | "route">;

/**
 * Submits a leave request for the actor, routes it and says whom to email. Pure of any
 * database or clock: everything arrives through `ports` and `env`. Refusals are thrown as
 * `DomainError` (see `submitLeaveRequest` for the codes), so the unit of work rolls back.
 */
export async function submitLeaveCore<R extends StoredLeaveRequest, P extends { isActive: boolean }>(
  ports: SubmitLeavePorts<R, P>,
  env: Env,
  facts: { draft: LeaveDraft; note: string | null },
): Promise<{ result: R & { headsUp: boolean }; notify: Notification[] }> {
  // Taken before the member lock, the order every service locks in.
  await ports.shareLockCompany();
  const requester = await ports.lockRequester();
  if (!requester?.isActive) throw new DomainError("forbidden");
  // Counted under the member lock, so parallel submits cannot all slip under the cap.
  if ((await ports.countRecentRequests(SUBMIT_WINDOW_MINUTES)) >= SUBMIT_LIMIT) throw new DomainError("rate_limited");

  const assessment = await ports.assess(facts.draft);
  const settings = await ports.companySettings();
  if (!settings) throw new DomainError("no_company");
  const decision = await ports.route(requester, settings);
  const informId = decision.kind === "auto_approve" ? (decision.informId ?? null) : null;
  const headsUp = decision.kind === "auto_approve" && decision.informId !== undefined;

  const final = await storeSubmitted(ports, env, { assessment, decision, note: facts.note });
  const notify = await submitNotifications(ports, env, { final, typeName: assessment.leaveType.name, decision, informId, headsUp });
  return { result: { ...final, headsUp }, notify };
}

/** Stores the assessed request as the actor's, then approves it when the decision says so; each step is recorded. */
async function storeSubmitted<R extends StoredLeaveRequest>(
  ports: StorePorts<R>,
  env: Env,
  input: { assessment: LeaveAssessment; decision: ApprovalDecision; note: string | null },
): Promise<R> {
  const { assessment, decision, note } = input;
  const created = await ports.insertRequest(
    {
      companyId: env.actor.companyId,
      userId: env.actor.id,
      leaveTypeId: assessment.leaveType.id,
      ...assessment.range,
      days: assessment.days,
      note,
      status: "pending",
      approverId: decision.approverId,
    },
    assessment.charges,
  );
  await ports.recordChange("requested", null, created);

  if (decision.kind !== "auto_approve") return created;
  assertTransition("pending", "approved");
  const approved = await ports.setApproved(created, env.now);
  if (!approved) throw new DomainError("conflict");
  await ports.recordChange("approved", created, approved);
  return approved;
}

/** The emails a submit sends after commit: to the requester, whoever is told, or the approver asked. */
async function submitNotifications<R extends StoredLeaveRequest>(
  ports: StorePorts<R>,
  env: Env,
  facts: { final: R; typeName: string; decision: ApprovalDecision; informId: string | null; headsUp: boolean },
): Promise<Notification[]> {
  const { final, typeName, decision, informId, headsUp } = facts;
  const { actor, appUrl } = env;
  const contacts = await ports.contacts([actor.id, decision.approverId, ...(informId ? [informId] : [])]);
  const me = contacts.get(actor.id);
  const approver = contacts.get(decision.approverId);
  const told = informId ? contacts.get(informId) : undefined;
  const leave = summarize(final, me, typeName);
  const mail: Notification[] = [];
  if (headsUp) {
    if (me) mail.push({ type: "leave.booked", to: me.email, data: { requestId: final.id, recipientName: me.name, leave, link: `${appUrl}/` } });
    if (told) {
      mail.push({
        type: "leave.heads_up",
        to: told.email,
        data: { requestId: final.id, recipientName: told.name, leave, alsoOff: await ports.alsoOffLine(final, told.id), link: `${appUrl}/calendar` },
      });
    }
  } else if (decision.kind === "auto_approve") {
    if (me) {
      mail.push({ type: "leave.approved", to: me.email, data: { requestId: final.id, recipientName: me.name, leave, reason: null, link: `${appUrl}/` } });
    }
  } else if (approver && approver.id !== actor.id) {
    const alsoOff = await ports.alsoOffLine(final, approver.id);
    mail.push({
      type: "leave.requested",
      to: approver.email,
      data: { requestId: final.id, recipientName: approver.name, leave, alsoOff, link: `${appUrl}/approvals`, approveLink: ports.approveLink(final.id, approver.id) },
    });
  }
  return mail;
}

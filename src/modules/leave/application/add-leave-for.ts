import "server-only";
import type { Actor } from "@/domain/actor";
import { DomainError, isDomainError } from "@/domain/errors";
import { canAddLeaveFor, canSeeLeaveDetails, type PersonOwnership } from "@/domain/leave-permissions";
import { summarize } from "@/modules/audit/recording";
import { draftRange, type LeaveAssessment, type LeaveDraft } from "@/modules/balances";
import { SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES, type SubmitLeaveInput } from "@/modules/leave/application/leave-requests";
import { assertTransition, type LeaveRange } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import type { Notification } from "@/modules/notifications";
import { personLabel } from "@/modules/people/domain";

/**
 * How many adds for one person, refused for want of days, someone who may not see their
 * balance gets in {@link REFUSED_ADD_WINDOW_MINUTES} before `addLeaveFor` stops
 * taking theirs for that person: enough to retry a mistyped date, too few to narrow a
 * balance down by halves.
 */
export const REFUSED_ADD_LIMIT = 3;
export const REFUSED_ADD_WINDOW_MINUTES = 24 * 60;

/** The person time off is added for, as the checks need them. */
export interface AddForPerson {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
}

/** What deciding who may add time off for someone asks of the world (shared with the preview). */
export interface AddForAccessPorts<P extends AddForPerson> {
  /** The facts that decide who manages the person: their manager, and their department's. */
  ownershipOf(person: P): Promise<PersonOwnership>;
  company(): Promise<{ managersSeeDetails: boolean } | undefined>;
}

/**
 * What adding time off on someone's behalf asks of the world, one question per method
 * (see `CancelLeavePorts` for the pattern). `addLeaveFor` supplies the Drizzle versions
 * inside one transaction; `tests/support/on-behalf-world.ts` supplies a fake. `R` is the
 * stored request, `P` the person as the store returns them.
 */
export interface OnBehalfPorts<R extends StoredLeaveRequest, P extends AddForPerson> extends AddForAccessPorts<P> {
  /** The company lock, shared: taken first, as submit takes it, before the person's. */
  shareLockCompany(): Promise<void>;
  /** The company's member, held for update until the unit of work ends. */
  lockPerson(userId: string): Promise<P | undefined>;
  /** How many requests, in any status, the person created in the last `minutes`. */
  countRecentRequests(userId: string, minutes: number): Promise<number>;
  /** How many of the actor's adds for the person were refused for want of days in the last `minutes`. */
  countRecentRefusals(subjectId: string, minutes: number): Promise<number>;
  /** Counts and checks the draft as the person's own request (`assessLeaveRequest`); throws its refusals. */
  assess(person: P, draft: LeaveDraft): Promise<LeaveAssessment>;
  /** Audits an add refused for want of days (`leave_request.add_refused`); writes nothing else. */
  recordRefusal(subjectId: string, attempted: { leaveTypeId: string } & LeaveRange): Promise<void>;
  insertRequest(values: Omit<StoredLeaveRequest, "id" | "decidedAt" | "decisionNote">): Promise<R>;
  /** Stores what the request costs per year. */
  insertRequestDays(requestId: string, charges: LeaveAssessment["charges"]): Promise<void>;
  /** Compare-and-set from `pending`; `undefined` when it moved meanwhile. */
  setApproved(created: R, decidedAt: Date): Promise<R | undefined>;
  /** Writes the audit row and the `leave.requested` / `leave.approved` event, by the actor. */
  recordChange(event: "requested" | "approved", before: R | null, after: R): Promise<void>;
  /** Active people only, by id. */
  contacts(ids: readonly (string | null)[]): Promise<Map<string, { id: string; name: string; email: string }>>;
}

/**
 * Who `actor` would add time off for, and whether they may see that person's balance:
 * the person must be active, and `actor` an admin, their direct manager or their
 * department's manager ({@link canAddLeaveFor}).
 */
export async function addForAccess<P extends AddForPerson>(
  ports: AddForAccessPorts<P>,
  actor: Actor,
  person: P | undefined,
): Promise<{ person: P; seesBalance: boolean }> {
  if (!person?.isActive) throw new DomainError("not_found");
  const owned = await ports.ownershipOf(person);
  if (!canAddLeaveFor(actor, owned)) throw new DomainError("forbidden");
  const company = await ports.company();
  if (!company) throw new DomainError("no_company");
  return { person, seesBalance: canSeeLeaveDetails(actor, owned, company.managersSeeDetails) };
}

/**
 * Runs `assess`, hiding how many days the person has left from someone who may not see
 * their balance (a manager, while the company keeps balances from managers): a shortfall
 * then says only that the days aren't there. Otherwise a shortfall names the person, so
 * its message reads "Ana only has…".
 */
export async function assessShown<A>(assess: () => Promise<A>, person: { name: string; email: string }, seesBalance: boolean): Promise<A> {
  try {
    return await assess();
  } catch (err) {
    if (!isDomainError(err, "insufficient_balance")) throw err;
    if (!seesBalance || !err.details || !("year" in err.details)) throw new DomainError("insufficient_balance");
    throw new DomainError("insufficient_balance", undefined, { ...err.details, person: personLabel(person) });
  }
}

type Env = { actor: Actor; now: Date; appUrl: string };

/** The rate limits on adds for `subject`, checked under their lock before the balance is looked at. */
async function assertAddAllowed(
  ports: Pick<OnBehalfPorts<StoredLeaveRequest, AddForPerson>, "countRecentRequests" | "countRecentRefusals">,
  subject: AddForPerson,
  seesBalance: boolean,
) {
  if ((await ports.countRecentRequests(subject.id, SUBMIT_WINDOW_MINUTES)) >= SUBMIT_LIMIT) {
    throw new DomainError("rate_limited");
  }
  // Counted under the person's lock, so concurrent adds can't slip past the limit.
  if (!seesBalance && (await ports.countRecentRefusals(subject.id, REFUSED_ADD_WINDOW_MINUTES)) >= REFUSED_ADD_LIMIT) {
    throw new DomainError("rate_limited");
  }
}

/**
 * Assesses the add; for someone who may not see the balance, a shortfall is audited
 * (committed, nothing else written) and `null` returned so the caller refuses it.
 */
async function assessOrRecordRefusal<R extends StoredLeaveRequest, P extends AddForPerson>(
  ports: OnBehalfPorts<R, P>,
  subject: P,
  input: SubmitLeaveInput,
  seesBalance: boolean,
): Promise<LeaveAssessment | null> {
  try {
    return await assessShown(() => ports.assess(subject, input), subject, seesBalance);
  } catch (err) {
    if (seesBalance || !isDomainError(err, "insufficient_balance")) throw err;
    // Committed (nothing else was written), then refused by the caller.
    await ports.recordRefusal(subject.id, { leaveTypeId: input.leaveTypeId, ...draftRange(input) });
    return null;
  }
}

/** Stores the assessed leave as `subject`'s, pending then approved by the actor, each recorded. */
async function storeApproved<R extends StoredLeaveRequest, P extends AddForPerson>(
  ports: OnBehalfPorts<R, P>,
  env: Env,
  facts: { subject: P; assessment: LeaveAssessment; note: string | null },
): Promise<R> {
  const { actor } = env;
  const { subject, assessment, note } = facts;
  const created = await ports.insertRequest({
    companyId: actor.companyId,
    userId: subject.id,
    leaveTypeId: assessment.leaveType.id,
    ...assessment.range,
    days: assessment.days,
    note,
    status: "pending",
    approverId: actor.id,
  });
  await ports.insertRequestDays(created.id, assessment.charges);
  await ports.recordChange("requested", null, created);

  assertTransition("pending", "approved");
  const approved = await ports.setApproved(created, env.now);
  if (!approved) throw new DomainError("conflict");
  await ports.recordChange("approved", created, approved);
  return approved;
}

/** The "time off was added for you" email to the person, when they are active. */
async function addedNotice<R extends StoredLeaveRequest, P extends AddForPerson>(ports: OnBehalfPorts<R, P>, env: Env, approved: R, typeName: string) {
  const contacts = await ports.contacts([approved.userId, env.actor.id]);
  const them = contacts.get(approved.userId);
  const me = contacts.get(env.actor.id);
  const mail: Notification[] = [];
  if (them) {
    mail.push({
      type: "leave.added",
      to: them.email,
      data: {
        requestId: approved.id,
        recipientName: them.name,
        leave: summarize(approved, them, typeName),
        addedByName: me ? personLabel(me) : "",
        link: `${env.appUrl}/`,
      },
    });
  }
  return mail;
}

/**
 * Adds time off for someone the actor manages, approved on the spot, and says whom to
 * email. Refusals are thrown as `DomainError` so the unit of work rolls back. An add
 * refused for want of days by someone who may not see the balance is the exception: its
 * audit row must commit, so the result is `null` (nothing else written) and the caller
 * refuses it after commit.
 */
export async function addLeaveForCore<R extends StoredLeaveRequest, P extends AddForPerson>(
  ports: OnBehalfPorts<R, P>,
  env: Env,
  facts: { userId: string; input: SubmitLeaveInput; note: string | null },
): Promise<{ result: (R & { personName: string }) | null; notify: Notification[] }> {
  // The order submit locks in: company (shared), then the member the leave is for.
  await ports.shareLockCompany();
  const { person: subject, seesBalance } = await addForAccess(ports, env.actor, await ports.lockPerson(facts.userId));
  await assertAddAllowed(ports, subject, seesBalance);
  const assessment = await assessOrRecordRefusal(ports, subject, facts.input, seesBalance);
  if (!assessment) return { result: null, notify: [] };
  const approved = await storeApproved(ports, env, { subject, assessment, note: facts.note });
  const notify = await addedNotice(ports, env, approved, assessment.leaveType.name);
  return { result: { ...approved, personName: personLabel(subject) }, notify };
}

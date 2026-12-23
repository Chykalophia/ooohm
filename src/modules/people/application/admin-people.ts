import "server-only";
/**
 * Admin use cases for people: list, invite (create + sign-in link), edit, resend the
 * invite, deactivate and reactivate. Deleting someone, the step after deactivating them,
 * is in `admin-people-deletion`.
 *
 * Every write runs in one transaction that first takes the company lock
 * (`lockCompany`), so the rules that span several people hold under concurrency: the
 * last-admin guard, the manager-cycle rule and the invite rate limit. Every change
 * writes `audit_log` and an `events_outbox` row in that transaction; emails go out
 * only after commit.
 */
import type { Transaction } from "@/db/types";
import type { Actor, Role } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { DomainError, isDomainError } from "@/domain/errors";
import { ADMIN_EVENT_TYPES, type Unattributed, type UserEventPayload } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { type PageCursor, readPage, textPart } from "@/domain/paging";
import { firstEditableAllowanceYear } from "@/modules/balances/domain";
import {
  assertKeepsAnActiveAdmin,
  assertNotSelfDeactivation,
  assertValidManager,
  isRole,
  managerCandidates,
  normalizeEmail,
  normalizePersonName,
  type ReportingLine,
} from "@/modules/people/domain/people";
import { personLabel } from "@/modules/people/domain/person";
import { yearInTimeZone } from "@/lib/dates";
import { log } from "@/lib/log";
import type { ServiceContext } from "@/server/context";
import { rerouteApprovals } from "@/modules/approvals";
import { countLiveApiKeys } from "@/modules/integrations/read-model";
import { countRecentActions } from "@/modules/audit/read-model";
import { findCompany, lockCompany } from "@/modules/organisation/read-model";
import { findDepartment, listDepartments } from "@/modules/organisation/read-model";
import { findLevel, listLevels } from "@/modules/organisation";
import { followDefaults } from "@/modules/balances";
import { isUniqueViolation } from "@/db/errors";
import { countLiveEndpoints } from "@/modules/integrations/read-model";
import {
  listPendingAssignedTo,
  listPendingRequestsOf,
  listPendingSelfRouted,
} from "@/modules/leave/read-model";
import { listLeaveTypesWithAllowance } from "@/modules/organisation/read-model";
import {
  deleteSessionsOf,
  emailInUse,
  findPerson,
  insertPerson,
  listActiveAdmins,
  listPeople as listPeopleRows,
  listPeopleNames,
  listReportingLines,
  lockPerson,
  updatePerson as updatePersonRow,
} from "@/modules/people/infrastructure/drizzle-users.repository";
import type { LockedCompanyDto, PeopleFilter, PersonDto } from "@/modules/people/application/dto";
import { toPersonDto } from "@/modules/people/application/queries";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { cancelScheduledScrubIn } from "@/modules/people/application/admin-people-deletion";
import { type BalanceSummary, loadAllowanceDefaults, summarizeBalances } from "@/modules/balances";
import { revokeFeedsOnDeactivation } from "@/modules/calendar";
import { commitThenNotify, type Notification } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

/** Most invites (new or resent) one admin may send per {@link INVITE_WINDOW_MINUTES}. */
export const INVITE_LIMIT = 30;
export const INVITE_WINDOW_MINUTES = 60;
/** People per page of the admin list. */
export const PEOPLE_PAGE_SIZE = 50;

/**
 * A people page's key: `[lower(name), email]`. Generous on length: imported names are
 * not held to the form's limit, and a key too long only reads as the first page.
 */
const PEOPLE_KEY = [textPart(500), textPart(320)] as const;

/** What an admin sets about a person. */
export interface PersonInput {
  name: string;
  departmentId: string | null;
  /** Their level, for allowance rules. Left out: unchanged (none for someone new). */
  levelId?: string | null | undefined;
  managerId: string | null;
  role: string;
  canSelfApprove: boolean;
}

export interface InviteInput extends PersonInput {
  email: string;
}

/** The audited view of a person. */
export function personSnapshot(p: PersonDto) {
  return {
    name: p.name,
    email: p.email,
    role: p.role,
    departmentId: p.departmentId,
    levelId: p.levelId,
    managerId: p.managerId,
    canSelfApprove: p.canSelfApprove,
    isActive: p.isActive,
  };
}

/** The `user.*` event payload for a person, before attribution. */
export function personPayload(p: PersonDto): Unattributed<UserEventPayload> {
  return {
    userId: p.id,
    email: p.email,
    name: p.name,
    role: p.role,
    departmentId: p.departmentId,
    levelId: p.levelId,
    managerId: p.managerId,
    canSelfApprove: p.canSelfApprove,
    isActive: p.isActive,
  };
}

function lineMap(rows: readonly ({ id: string } & ReportingLine)[]): Map<string, ReportingLine> {
  return new Map(rows.map((r) => [r.id, { managerId: r.managerId, isActive: r.isActive }]));
}

/** @throws DomainError `invalid_input` for a malformed field. */
function normalizePersonInput(input: PersonInput): {
  name: string;
  role: Role;
  departmentId: string | null;
  levelId?: string | null | undefined;
  managerId: string | null;
  canSelfApprove: boolean;
} {
  if (!isRole(input.role)) throw new DomainError("invalid_input", "Unknown role.");
  if (input.departmentId !== null && !isUuid(input.departmentId)) throw new DomainError("invalid_input", "Unknown department.");
  if (input.levelId !== undefined && input.levelId !== null && !isUuid(input.levelId)) throw new DomainError("invalid_input", "Unknown level.");
  if (input.managerId !== null && (input.managerId.length === 0 || input.managerId.length > 100)) {
    throw new DomainError("invalid_input", "Unknown manager.");
  }
  return {
    name: normalizePersonName(input.name),
    role: input.role,
    departmentId: input.departmentId,
    ...(input.levelId !== undefined && { levelId: input.levelId }),
    managerId: input.managerId,
    canSelfApprove: input.canSelfApprove === true,
  };
}

/** @throws DomainError `invalid_input` when the level is not one of the company's. */
async function assertLevel(tx: Transaction, companyId: string, levelId: string | null | undefined): Promise<void> {
  if (levelId && !(await findLevel(tx, companyId, levelId))) throw new DomainError("invalid_input", "Unknown level.");
}

/** @throws DomainError `invalid_input` when the department is not one of the company's. */
async function assertDepartment(tx: Transaction, companyId: string, departmentId: string | null): Promise<void> {
  if (departmentId !== null && !(await findDepartment(tx, companyId, departmentId))) {
    throw new DomainError("invalid_input", "Unknown department.");
  }
}

/**
 * Counts the actor's invites (new and resent) in the window. Runs under the company
 * lock, so parallel invites by one admin cannot all slip under the cap.
 *
 * @throws DomainError `rate_limited`.
 */
async function assertUnderInviteLimit(tx: Transaction, actor: Actor): Promise<void> {
  const sent = await countRecentActions(
    tx,
    // People added by a CSV import have their own limit (`admin-people-import`).
    { companyId: actor.companyId, actorId: actor.id, actions: [ADMIN_EVENT_TYPES.userCreated, ADMIN_EVENT_TYPES.userInviteResent], via: null },
    INVITE_WINDOW_MINUTES,
  );
  if (sent >= INVITE_LIMIT) throw new DomainError("rate_limited");
}

/**
 * The invite email for `person`. The sign-in link is issued at send time, after commit,
 * because the account it signs into must exist first. A failure (link or SMTP) is
 * logged as `invite_email_failed` with the person's id, never their address.
 */
export function inviteEmail(ctx: ServiceContext, person: PersonDto, inviterName: string, companyName: string): Notification {
  return {
    type: "invite",
    to: person.email,
    data: { userId: person.id, recipientName: person.name, inviterName, companyName, signInUrl: `${ctx.appUrl}/sign-in` },
  };
}

/** Locks the company and checks the actor is still an active admin of it. */
export async function beginAdminChange(tx: Transaction, actor: Actor): Promise<LockedCompanyDto> {
  const company = await lockCompany(tx, actor.companyId);
  if (!company) throw new DomainError("no_company");
  await assertActiveAdmin(tx, actor);
  return { id: company.id, name: company.name, timezone: company.timezone };
}

export async function inviterName(tx: Transaction, actor: Actor): Promise<string> {
  const me = await findPerson(tx, actor.companyId, actor.id);
  return me ? personLabel(me) : "";
}

/**
 * One page of the company's people for the admin list, by name, with department and
 * manager names. Deleted people (tombstones) never appear. Three queries in parallel:
 * the page, the departments (for the filter) and the company (its time zone, for dates).
 *
 * @param page From a previous page's `previous` or `next`; the first page when absent.
 * @returns At most {@link PEOPLE_PAGE_SIZE} people, and the cursors either side.
 * @throws DomainError `forbidden` for a non-admin, `no_company`.
 */
export async function listPeople(ctx: ServiceContext, actor: Actor, filter: Omit<PeopleFilter, "page">, page?: PageCursor) {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const departmentId = filter.departmentId && isUuid(filter.departmentId) ? filter.departmentId : undefined;
    const [people, departments, company] = await Promise.all([
      readPage({
        cursor: page,
        size: PEOPLE_PAGE_SIZE,
        checks: PEOPLE_KEY,
        read: (request, limit) => listPeopleRows(ctx.db, actor.companyId, { ...filter, departmentId, page: request }, limit),
        keyOf: (p) => [p.sortName, p.email],
      }),
      listDepartments(ctx.db, actor.companyId),
      findCompany(ctx.db, actor.companyId),
    ]);
    if (!company) throw new DomainError("no_company");
    return { people: people.items, previous: people.previous, next: people.next, departments, timezone: company.timezone };
  });
}

/**
 * The pickers the invite and edit forms need: departments, and the people `personId`
 * may report to (active, not themself, no reporting loop). Three queries in parallel.
 */
export async function getPersonFormOptions(ctx: ServiceContext, actor: Actor, personId: string | null) {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const [departments, levels, lines, names] = await Promise.all([
      listDepartments(ctx.db, actor.companyId),
      listLevels(ctx.db, actor.companyId),
      listReportingLines(ctx.db, actor.companyId),
      listPeopleNames(ctx.db, actor.companyId),
    ]);
    const allowed = new Set(managerCandidates(personId, lineMap(lines)));
    // Keep the person's current manager pickable even when no longer valid (e.g.
    // deactivated), so saving other fields never silently clears it. Saving it unchanged
    // is allowed; choosing it anew is not.
    const current = personId ? lines.find((l) => l.id === personId)?.managerId : null;
    return {
      departments,
      /** Empty when the company uses no levels; the form then leaves the field out. */
      levels,
      managers: names
        .filter((n) => allowed.has(n.id) || n.id === current)
        .map((n) => ({ id: n.id, label: n.isActive ? personLabel(n) : `${personLabel(n)} (deactivated)` })),
    };
  });
}

/**
 * One person as their admin page shows them, with their balance per active leave type
 * (plus archived types they have an allowance or booked days for) for `year` (default:
 * the current year in the company's time zone), computed by the same balance code as
 * their dashboard. `balances` is `null` when the company's
 * allowance policy is unknown.
 *
 * @throws DomainError `forbidden` for a non-admin, `not_found` for someone outside the
 *   actor's company.
 */
export async function getPersonDetail(ctx: ServiceContext, actor: Actor, userId: string, year?: number) {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const [person, company, types] = await Promise.all([
      findPerson(ctx.db, actor.companyId, userId),
      findCompany(ctx.db, actor.companyId),
      listLeaveTypesWithAllowance(ctx.db, actor.companyId),
    ]);
    if (!person) throw new DomainError("not_found");
    if (!company) throw new DomainError("no_company");
    const balanceYear = year ?? yearInTimeZone(company.timezone, ctx.now());
    const defaults = await loadAllowanceDefaults(ctx.db, actor.companyId, [person.id]);
    const balances: BalanceSummary | null = await summarizeBalances(ctx.db, { id: person.id, companyId: actor.companyId }, {
      allowancePolicy: company.allowancePolicy,
      types,
      year: balanceYear,
      defaults,
    }).catch((err: unknown) => {
      if (!isDomainError(err, "policy_unavailable")) throw err;
      log.error({ err, companyId: actor.companyId }, "allowance_policy_unavailable");
      return null;
    });
    return {
      person: toPersonDto(person),
      timezone: company.timezone,
      year: balanceYear,
      /** Allowances of years before this one are closed; see `firstEditableAllowanceYear`. */
      firstEditableYear: firstEditableAllowanceYear(yearInTimeZone(company.timezone, ctx.now())),
      balances,
      /** Each type's allowance settings, by id, for the allowance editor: the default is this person's (allowance rules applied). */
      leaveTypes: new Map(
        types.map((t) => [t.id, { countsAgainstAllowance: t.countsAgainstAllowance, defaultAllowanceDays: defaults(person.id, t) }]),
      ),
    };
  });
}

/**
 * Invites a person: creates their account in the actor's company and, after commit,
 * emails them a sign-in link. Never goes through Better Auth's sign-up, so access stays
 * invite-only. Inviting an admin re-routes any request an admin had routed to
 * themself for want of another admin (see {@link rerouteApprovals}).
 *
 * @returns `ok` with the new person, or `err` with `forbidden` (not an admin),
 *   `invalid_input`, `already_exists` (the email has an account, in this company or any
 *   other: the message does not say which), `invalid_manager`, or `rate_limited` (over
 *   {@link INVITE_LIMIT} invites in {@link INVITE_WINDOW_MINUTES} minutes). A failure rolls
 *   everything back first, and no email goes out.
 */
export function invitePerson(ctx: ServiceContext, actor: Actor, input: InviteInput): Promise<ServiceResult<PersonDto>> {
  return attempt(() => invite(ctx, actor, input));
}

async function invite(ctx: ServiceContext, actor: Actor, input: InviteInput): Promise<PersonDto> {
  assertCanAdminister(actor);
  const email = normalizeEmail(input.email);
  const fields = normalizePersonInput(input);

  try {
    return await commitThenNotify(ctx, actor.companyId, async (tx) => {
      const company = await beginAdminChange(tx, actor);
      await assertUnderInviteLimit(tx, actor);
      if (await emailInUse(tx, email)) throw new DomainError("already_exists");
      await assertDepartment(tx, actor.companyId, fields.departmentId);
      await assertLevel(tx, actor.companyId, fields.levelId);
      assertValidManager(null, fields.managerId, lineMap(await listReportingLines(tx, actor.companyId)));

      const person = toPersonDto(await insertPerson(tx, { id: ctx.ids.next(), companyId: actor.companyId, email, ...fields }));
      await recordAdminChange(tx, actor, {
        type: ADMIN_EVENT_TYPES.userCreated,
        entityType: "user",
        entityId: person.id,
        subjectUserId: person.id,
        before: null,
        after: personSnapshot(person),
        payload: personPayload(person),
      });
      const rerouted = person.role === "admin" ? await rerouteApprovals(ctx, tx, actor, await listPendingSelfRouted(tx, actor.companyId)) : null;
      return {
        result: person,
        notify: [inviteEmail(ctx, person, await inviterName(tx, actor), company.name), ...(rerouted?.notify ?? [])],
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new DomainError("already_exists");
    throw err;
  }
}

/**
 * Emails an active person a fresh sign-in link, as the invite did. Counts towards the
 * invite rate limit and is audited (`user.invite_resent`).
 *
 * @returns `ok` with the person, or `err` with `forbidden` (not an admin, or the person is
 *   deactivated), `not_found`, or `rate_limited`.
 */
export function resendInvite(ctx: ServiceContext, actor: Actor, userId: string): Promise<ServiceResult<PersonDto>> {
  return attempt(() => resend(ctx, actor, userId));
}

async function resend(ctx: ServiceContext, actor: Actor, userId: string): Promise<PersonDto> {
  assertCanAdminister(actor);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    const company = await beginAdminChange(tx, actor);
    const personRow = await findPerson(tx, actor.companyId, userId);
    if (!personRow) throw new DomainError("not_found");
    if (!personRow.isActive) throw new DomainError("forbidden");
    const person = toPersonDto(personRow);
    await assertUnderInviteLimit(tx, actor);
    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.userInviteResent,
      entityType: "user",
      entityId: person.id,
      subjectUserId: person.id,
      before: null,
      after: { email: person.email },
      payload: personPayload(person),
    });
    return { result: person, notify: [inviteEmail(ctx, person, await inviterName(tx, actor), company.name)] };
  });
}

/** What an edit did. */
export interface PersonUpdateResult {
  person: PersonDto;
  /** Pending requests that moved to another approver because of the edit. */
  requestsReassigned: number;
}

/** The checks an edit must pass before anything is written (department, level, manager and the last admin). */
async function assertEditAllowed(tx: Transaction, actor: Actor, before: PersonDto, fields: ReturnType<typeof normalizePersonInput>): Promise<void> {
  await assertDepartment(tx, actor.companyId, fields.departmentId);
  await assertLevel(tx, actor.companyId, fields.levelId);
  if (fields.managerId !== before.managerId) {
    assertValidManager(before.id, fields.managerId, lineMap(await listReportingLines(tx, actor.companyId)));
  }
  if (fields.role !== before.role) {
    const admins = await listActiveAdmins(tx, actor.companyId);
    assertKeepsAnActiveAdmin(
      { personId: before.id, before, after: { role: fields.role, isActive: before.isActive } },
      admins.map((a) => a.id),
    );
  }
}

/**
 * Edits a person's name, department, manager, role and self-approval. Their email is
 * their sign-in identity and cannot be changed here.
 *
 * Approval rights follow the edit at once, in the same transaction, so a change never
 * leaves someone deciding requests they no longer have a reason to decide:
 * - Demoting an admin re-routes the pending requests assigned to them by the approval
 *   rule (see {@link rerouteApprovals}); those whose requester they still manage stay.
 *   Their own pending requests are re-routed too: one they had routed to themself as
 *   the only admin moves to whoever the rule now picks.
 * - Changing someone's manager or department re-routes that person's own pending
 *   requests, so the new manager (or department manager, or the admin fallback) gets
 *   them and the old one loses them. That includes an admin's request routed to themself.
 * - Promoting someone to admin re-routes every request an admin had routed to themself
 *   for want of another admin.
 * Each moved request writes `leave_request.reassigned` / `leave.reassigned`, and its
 * new approver gets a review email after commit.
 *
 * @returns `ok` with the person after the change (unchanged, with nothing recorded, when
 *   nothing differs), or `err` with `forbidden`, `not_found`, `invalid_input`,
 *   `invalid_manager`, `manager_cycle`, or `last_admin` (demoting the last active admin).
 *   A failure rolls everything back first.
 */
export function updatePerson(ctx: ServiceContext, actor: Actor, userId: string, input: PersonInput): Promise<ServiceResult<PersonUpdateResult>> {
  return attempt(() => editPerson(ctx, actor, userId, input));
}

async function editPerson(ctx: ServiceContext, actor: Actor, userId: string, input: PersonInput): Promise<PersonUpdateResult> {
  assertCanAdminister(actor);
  const fields = normalizePersonInput(input);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    const company = await beginAdminChange(tx, actor);
    const beforeRow = await lockPerson(tx, actor.companyId, userId);
    if (!beforeRow) throw new DomainError("not_found");
    const before = toPersonDto(beforeRow);
    await assertEditAllowed(tx, actor, before, fields);

    const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter((k) => fields[k] !== before[k]);
    if (changed.length === 0) return { result: { person: before, requestsReassigned: 0 }, notify: [] };
    const placed = before.departmentId !== fields.departmentId || (fields.levelId !== undefined && before.levelId !== fields.levelId);
    const defaultsBefore = placed ? await loadAllowanceDefaults(tx, actor.companyId, [before.id]) : null;
    const after = toPersonDto(await updatePersonRow(tx, actor.companyId, before.id, fields));
    if (defaultsBefore) {
      await followDefaults(tx, actor, {
        userIds: [after.id],
        fromYear: yearInTimeZone(company.timezone, ctx.now()),
        before: defaultsBefore,
        after: await loadAllowanceDefaults(tx, actor.companyId, [after.id]),
      });
    }
    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.userUpdated,
      entityType: "user",
      entityId: after.id,
      subjectUserId: after.id,
      before: personSnapshot(before),
      after: personSnapshot(after),
      payload: personPayload(after),
    });

    const demoted = before.role === "admin" && after.role !== "admin";
    const affected = [
      ...(demoted ? await listPendingAssignedTo(tx, actor.companyId, after.id) : []),
      ...(demoted || before.managerId !== after.managerId || before.departmentId !== after.departmentId
        ? await listPendingRequestsOf(tx, actor.companyId, after.id)
        : []),
      ...(before.role !== "admin" && after.role === "admin" ? await listPendingSelfRouted(tx, actor.companyId) : []),
    ];
    const { reassigned, notify } = await rerouteApprovals(ctx, tx, actor, affected);
    return { result: { person: after, requestsReassigned: reassigned }, notify };
  });
}

/** What a deactivation did besides flipping the flag. */
export interface DeactivationResult {
  person: PersonDto;
  sessionsRevoked: number;
  feedsRevoked: number;
  /** Pending requests that were waiting on this person and now wait on someone else. */
  requestsReassigned: number;
  /**
   * Unrevoked API keys and undeleted webhook endpoints this person created. They belong
   * to the company and keep working; they are reported because the person saw each key
   * and signing secret in full, so an admin may want to revoke or rotate them.
   */
  liveApiKeysCreated: number;
  liveWebhookEndpointsCreated: number;
}

/**
 * Deactivates a person: they can no longer sign in (every session is deleted, and the
 * session hook refuses new ones), their calendar feed links are turned off, and they
 * drop out of approvals, calendars and emails. Their own requests stay as they are.
 *
 * Pending requests they were assigned to approve move to whoever the approval rule
 * now picks for each requester (their active manager, else their department's active
 * manager, else the longest-standing other active admin; never self-approval), each with a `leave.reassigned` event and a
 * review email to the new approver after commit.
 *
 * API keys and webhook endpoints they created stay (they belong to the company); the
 * result counts the live ones so the admin can review them.
 *
 * Doing it again to someone already inactive changes and records nothing.
 *
 * @returns `ok` with what the deactivation did, or `err` with `forbidden`, `not_found`,
 *   `self_change_not_allowed` (the actor themself), or `last_admin`. A failure rolls
 *   everything back first.
 */
export function deactivatePerson(ctx: ServiceContext, actor: Actor, userId: string): Promise<ServiceResult<DeactivationResult>> {
  return attempt(() => deactivate(ctx, actor, userId));
}

async function deactivate(ctx: ServiceContext, actor: Actor, userId: string): Promise<DeactivationResult> {
  assertCanAdminister(actor);
  assertNotSelfDeactivation(actor.id, userId);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    await beginAdminChange(tx, actor);
    const beforeRow = await lockPerson(tx, actor.companyId, userId);
    if (!beforeRow) throw new DomainError("not_found");
    const before = toPersonDto(beforeRow);
    const credentials = async () => ({
      liveApiKeysCreated: await countLiveApiKeys(tx, actor.companyId, before.id),
      liveWebhookEndpointsCreated: await countLiveEndpoints(tx, actor.companyId, before.id),
    });
    if (!before.isActive) {
      return { result: { person: before, sessionsRevoked: 0, feedsRevoked: 0, requestsReassigned: 0, ...(await credentials()) }, notify: [] };
    }
    const adminsBefore = await listActiveAdmins(tx, actor.companyId);
    assertKeepsAnActiveAdmin(
      { personId: before.id, before, after: { role: before.role, isActive: false } },
      adminsBefore.map((a) => a.id),
    );

    const now = ctx.now();
    const after = toPersonDto(await updatePersonRow(tx, actor.companyId, before.id, { isActive: false }));
    const sessionsRevoked = await deleteSessionsOf(tx, before.id);
    const feedsRevoked = await revokeFeedsOnDeactivation(tx, actor.companyId, before.id, actor.source, now);
    const { reassigned, notify } = await rerouteApprovals(ctx, tx, actor, await listPendingAssignedTo(tx, actor.companyId, before.id));

    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.userDeactivated,
      entityType: "user",
      entityId: after.id,
      subjectUserId: after.id,
      before: personSnapshot(before),
      after: { ...personSnapshot(after), sessionsRevoked, feedsRevoked, requestsReassigned: reassigned },
      payload: personPayload(after),
    });
    return { result: { person: after, sessionsRevoked, feedsRevoked, requestsReassigned: reassigned, ...(await credentials()) }, notify };
  });
}

/**
 * Reactivates a person: they can sign in again (with a new link; old sessions are
 * gone) and appear in approvals and calendars. Calendar links turned off at
 * deactivation stay off; they can create new ones. Requests that moved off them while
 * they were away stay where they are, except any an admin had routed to themself for
 * want of another approver: those are re-routed, so a returning admin or manager takes
 * them (see {@link rerouteApprovals}). A full scrub scheduled for them is cancelled
 * (`user.deletion_cancelled`), since only a deactivated person can wait for one.
 *
 * Doing it to someone already active changes and records nothing.
 *
 * @returns `ok` with the person, or `err` with `forbidden` or `not_found`.
 */
export function reactivatePerson(ctx: ServiceContext, actor: Actor, userId: string): Promise<ServiceResult<PersonDto>> {
  return attempt(() => reactivate(ctx, actor, userId));
}

async function reactivate(ctx: ServiceContext, actor: Actor, userId: string): Promise<PersonDto> {
  assertCanAdminister(actor);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    await beginAdminChange(tx, actor);
    const beforeRow = await lockPerson(tx, actor.companyId, userId);
    if (!beforeRow) throw new DomainError("not_found");
    const before = toPersonDto(beforeRow);
    if (before.isActive) return { result: before, notify: [] };
    // Only a deactivated person can wait for a scrub, so coming back cancels it (audited).
    await cancelScheduledScrubIn(tx, actor, before);
    const after = toPersonDto(await updatePersonRow(tx, actor.companyId, before.id, { isActive: true }));
    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.userReactivated,
      entityType: "user",
      entityId: after.id,
      subjectUserId: after.id,
      before: personSnapshot(before),
      after: personSnapshot(after),
      payload: personPayload(after),
    });
    const { notify } = await rerouteApprovals(ctx, tx, actor, await listPendingSelfRouted(tx, actor.companyId));
    return { result: after, notify };
  });
}

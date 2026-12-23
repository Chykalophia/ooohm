import "server-only";
/**
 * Admin use cases for deleting a person, the step after deactivating them:
 *
 * - **Full scrub** (`scrubbed`, the default): nothing about them remains. Their requests,
 *   allowances and the audit entries about them are deleted, their name and email are
 *   redacted from every stored payload, and their row becomes "Former employee #<id>".
 * - **Keep records** (`records_kept`): their sign-in and email go; their history stays
 *   under "<Name> (deleted)", and the email can be invited again as a new account.
 *
 * The `user` row is never removed: it stays as a tombstone so every foreign key holds.
 * Either delete runs in one transaction under the company lock and the person's member
 * lock, and writes exactly one audit row (`user.deleted`, `after` = mode and counts) and
 * one `user.deleted` event, neither with a name or email.
 *
 * With the company's grace option on, a full scrub is scheduled instead
 * (`DELETION_GRACE_DAYS`, with undo) and the daily job runs it ({@link runDueScrubs}),
 * attributed to the system on the requesting admin's behalf.
 */
import type { Executor, Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { bySystem, CHANGE_PROCESSES } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import {
  ADMIN_EVENT_TYPES,
  type Unattributed,
  type UserDeletionScheduleEventPayload,
} from "@/domain/events";
import {
  assertConfirmed,
  assertDeletable,
  confirmationTarget,
  type DeletionBlockers,
  type DeletionCounts,
  type DeletionMode,
  deletionBlockers,
  describeDeletion,
  isBlocked,
  isDeletionMode,
  scrubDueAt,
} from "@/modules/people/domain/person-deletion";
import { personLabel } from "@/modules/people/domain/person";
import { log } from "@/lib/log";
import type { ServiceContext } from "@/server/context";
import { findCompany, lockCompany } from "@/modules/organisation/read-model";
import {
  clearScrubSchedule,
  countDeletionFacts,
  countPendingAssignedTo,
  findScrubRequest,
  type DueScrubCursor,
  listDueScrubs,
  listReportsOf,
  scheduleScrub,
} from "@/modules/people/infrastructure/drizzle-person-deletion.repository";
import { findPerson, listActiveAdmins, lockPerson } from "@/modules/people/infrastructure/drizzle-users.repository";
import type { PersonDto } from "@/modules/people/application/dto";
import { toPersonDto } from "@/modules/people/application/queries";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { inTransaction } from "@/modules/notifications";
import { type DeletionCountsDone, executeDeletion } from "./admin-people-erasure";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

export type { DeletionCountsDone } from "./admin-people-erasure";
export { exportPersonRecords } from "./admin-people-export";

/** Most scheduled scrubs one daily run carries out; the rest wait for the next run. */
export const SCRUBS_PER_RUN = 50;

/** Most due scrubs one run looks at, carried out or not, so blocked ones cannot make a run endless. */
const SCRUB_CHECKS_PER_RUN = 500;

/** What the delete confirmation shows: what blocks it, or what each mode would remove. */
export interface DeletionPreview {
  person: PersonDto;
  /** What the admin types to confirm: the name as shown (the email when it is blank). */
  confirmName: string;
  blockers: DeletionBlockers;
  blocked: boolean;
  counts: DeletionCounts;
  describe: Record<DeletionMode, { removes: string[]; keeps: string[] }>;
  /** The company's grace option: a full scrub waits `DELETION_GRACE_DAYS`, with undo. */
  deletionGrace: boolean;
  /**
   * A scheduled scrub whose date has passed but which the rules now refuse: the daily
   * job leaves it waiting until `blockers` are sorted out.
   */
  scrubWaiting: boolean;
}

/** The facts behind the rules, read inside the caller's transaction (or on the pool for a preview). */
async function loadFacts(ex: Executor, companyId: string, person: PersonDto) {
  const [reports, pendingApprovals, admins] = await Promise.all([
    listReportsOf(ex, companyId, person.id),
    countPendingAssignedTo(ex, companyId, person.id),
    listActiveAdmins(ex, companyId),
  ]);
  return {
    person,
    reports: reports.map((r) => ({ id: r.id, name: personLabel(r) })),
    pendingApprovals,
    activeAdminIds: admins.map((a) => a.id),
  };
}

/**
 * Everything the delete dialog needs about one person: what blocks deleting them (still
 * active, people who report to them, pending requests waiting on them, the last admin),
 * and what each mode would remove, counted from the database.
 *
 * @throws DomainError `forbidden` (not an admin), `not_found` (another company's id, or
 *   someone already deleted), `no_company`.
 */
export async function getDeletionPreview(ctx: ServiceContext, actor: Actor, userId: string): Promise<DeletionPreview> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const [personRow, company] = await Promise.all([findPerson(ctx.db, actor.companyId, userId), findCompany(ctx.db, actor.companyId)]);
    if (!personRow) throw new DomainError("not_found");
    if (!company) throw new DomainError("no_company");
    const person = toPersonDto(personRow);
    const [facts, counts] = await Promise.all([loadFacts(ctx.db, actor.companyId, person), countDeletionFacts(ctx.db, actor.companyId, person.id)]);
    const blockers = deletionBlockers(facts);
    return {
      person,
      confirmName: confirmationTarget(person),
      blockers,
      blocked: isBlocked(blockers),
      counts,
      describe: { scrubbed: describeDeletion("scrubbed", counts), records_kept: describeDeletion("records_kept", counts) },
      deletionGrace: company.deletionGrace,
      scrubWaiting: person.scrubScheduledAt !== null && person.scrubScheduledAt.getTime() <= ctx.now().getTime() && isBlocked(blockers),
    };
  });
}


export type DeletionOutcome =
  | { outcome: "deleted"; userId: string; mode: DeletionMode; tombstoneName: string; counts: DeletionCountsDone }
  | {
      outcome: "scheduled";
      userId: string;
      scheduledFor: Date;
      /** Whether it was scheduled before this call, which then changed nothing. */
      alreadyScheduled: boolean;
    };



/**
 * The context an erasing transaction runs in. Erasure deletes and rewrites `audit_log`
 * rows, which only the erasure login may do when `DATABASE_ERASURE_URL` is set; every
 * other transaction runs as the app role and can only add to the log.
 */
function erasureContext(ctx: ServiceContext): ServiceContext {
  return ctx.erasureDb ? { ...ctx, db: ctx.erasureDb } : ctx;
}

/** Locks the company and checks the actor is still an active admin of it. */
async function beginAdminChange(tx: Transaction, actor: Actor): Promise<{ deletionGrace: boolean }> {
  const company = await lockCompany(tx, actor.companyId);
  if (!company) throw new DomainError("no_company");
  await assertActiveAdmin(tx, actor);
  return { deletionGrace: company.deletionGrace };
}

/**
 * Deletes a deactivated person, or, for a full scrub with the company's grace option on,
 * schedules it (`user.deletion_scheduled`; asking again while scheduled changes nothing).
 * Choosing to keep records runs at once, even when a scrub was scheduled.
 *
 * @param input.mode `scrubbed` or `records_kept`.
 * @param input.confirmName The person's full name, as the admin typed it.
 * @returns `ok` with what was done, or `err` with `forbidden`, `not_found` (another
 *   company's id, or already deleted), `invalid_input` (unknown mode),
 *   `confirmation_mismatch`, or `deletion_blocked` with its blockers as `details`: still
 *   active, manages people, has pending requests to decide, or is the last admin. A
 *   failure rolls everything back first.
 */
export function deletePerson(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  input: { mode: string; confirmName: string },
): Promise<ServiceResult<DeletionOutcome>> {
  return attempt(() => deleteOrSchedule(ctx, actor, userId, input));
}

async function deleteOrSchedule(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  input: { mode: string; confirmName: string },
): Promise<DeletionOutcome> {
  assertCanAdminister(actor);
  const mode = input.mode;
  if (!isDeletionMode(mode)) throw new DomainError("invalid_input", "Unknown delete mode.");
  return inTransaction(erasureContext(ctx), actor.companyId, async (tx): Promise<DeletionOutcome> => {
    const company = await beginAdminChange(tx, actor);
    const personRow = await lockPerson(tx, actor.companyId, userId);
    if (!personRow) throw new DomainError("not_found");
    const person = toPersonDto(personRow);
    assertConfirmed(input.confirmName, person);
    assertDeletable(await loadFacts(tx, actor.companyId, person));
    const now = ctx.now();

    if (mode === "scrubbed" && company.deletionGrace) {
      if (person.scrubScheduledAt) return { outcome: "scheduled", userId: person.id, scheduledFor: person.scrubScheduledAt, alreadyScheduled: true };
      const scheduledFor = scrubDueAt(now);
      await scheduleScrub(tx, actor.companyId, person.id, { at: scheduledFor, requestedBy: actor.id });
      const payload: Unattributed<UserDeletionScheduleEventPayload> = { userId: person.id, scheduledFor: scheduledFor.toISOString() };
      await recordAdminChange(tx, actor, {
        type: ADMIN_EVENT_TYPES.userDeletionScheduled,
        entityType: "user",
        entityId: person.id,
        subjectUserId: person.id,
        before: null,
        after: { scheduledFor: scheduledFor.toISOString() },
        payload,
      });
      return { outcome: "scheduled", userId: person.id, scheduledFor, alreadyScheduled: false };
    }

    // Keeping records never waits; it replaces a scrub scheduled before.
    const done = await executeDeletion(tx, { companyId: actor.companyId, person, mode, source: actor.source, now });
    return { outcome: "deleted", userId: person.id, mode, ...done };
  });
}

/**
 * Clears a scheduled scrub inside `tx` and records it (`user.deletion_cancelled`). The
 * caller holds the company and member locks. @returns Whether one was scheduled.
 */
export async function cancelScheduledScrubIn(tx: Transaction, actor: Actor, person: PersonDto): Promise<boolean> {
  if (!person.scrubScheduledAt) return false;
  if (!(await clearScrubSchedule(tx, actor.companyId, person.id))) return false;
  const scheduledFor = person.scrubScheduledAt.toISOString();
  const payload: Unattributed<UserDeletionScheduleEventPayload> = { userId: person.id, scheduledFor };
  await recordAdminChange(tx, actor, {
    type: ADMIN_EVENT_TYPES.userDeletionCancelled,
    entityType: "user",
    entityId: person.id,
    subjectUserId: person.id,
    before: { scheduledFor },
    after: null,
    payload,
  });
  return true;
}

/**
 * Undoes a scheduled scrub: the person stays, deactivated. Doing it when nothing is
 * scheduled changes and records nothing.
 *
 * @returns `ok` with whether a scrub was scheduled (and now is not), or `err` with
 *   `forbidden` or `not_found`.
 */
export function cancelScheduledDeletion(ctx: ServiceContext, actor: Actor, userId: string): Promise<ServiceResult<boolean>> {
  return attempt(() => cancelScheduled(ctx, actor, userId));
}

async function cancelScheduled(ctx: ServiceContext, actor: Actor, userId: string): Promise<boolean> {
  assertCanAdminister(actor);
  return inTransaction(ctx, actor.companyId, async (tx) => {
    await beginAdminChange(tx, actor);
    const personRow = await lockPerson(tx, actor.companyId, userId);
    if (!personRow) throw new DomainError("not_found");
    return cancelScheduledScrubIn(tx, actor, toPersonDto(personRow));
  });
}

/** What one run of the scheduled-scrub job did. */
export interface ScrubRunResult {
  scrubbed: number;
  /**
   * Due scrubs a rule now refuses (say, someone reports to them again): left scheduled,
   * retried on the next run, and shown on the person's page with what blocks them.
   */
  blocked: number;
}

/**
 * The daily job's step: carries out every full scrub whose grace period has ended (at most
 * `limit`), each in its own transaction under the company lock and the person's member
 * lock, attributed to the system (`scheduled_scrub`) on behalf of the admin who asked.
 * The rules are checked again first; a scrub they now refuse is logged
 * (`scheduled_scrub_blocked`), left scheduled and passed over, so it never holds up the
 * ones due after it. A failure of one is logged and does not stop the others.
 */
export async function runDueScrubs(ctx: ServiceContext, options: { limit?: number } = {}): Promise<ScrubRunResult> {
  const now = ctx.now();
  const limit = options.limit ?? SCRUBS_PER_RUN;
  const result: ScrubRunResult = { scrubbed: 0, blocked: 0 };
  let checked = 0;
  let cursor: DueScrubCursor | undefined;
  while (result.scrubbed < limit && checked < SCRUB_CHECKS_PER_RUN) {
    const due = await listDueScrubs(ctx.db, now, Math.min(limit, SCRUB_CHECKS_PER_RUN - checked), cursor);
    if (due.length === 0) break;
    const last = due.at(-1)!;
    cursor = { at: last.scrubScheduledAt!, id: last.id };
    checked += due.length;
    for (const { id, companyId } of due) {
      if (result.scrubbed >= limit) break;
      if (!companyId) continue;
      const outcome = await runOneDueScrub(ctx, id, companyId, now);
      if (outcome === "scrubbed") result.scrubbed++;
      if (outcome === "blocked") result.blocked++;
    }
  }
  return result;
}

/** One due scrub, in its own transaction. Never throws: a failure is logged. */
type DueScrubOutcome = "scrubbed" | "blocked" | "gone" | "failed";

async function runOneDueScrub(ctx: ServiceContext, id: string, companyId: string, now: Date): Promise<DueScrubOutcome> {
  try {
    const outcome = await inTransaction(erasureContext(ctx), companyId, async (tx): Promise<DueScrubOutcome> => {
      if (!(await lockCompany(tx, companyId))) return "gone";
      const personRow = await lockPerson(tx, companyId, id);
      if (!personRow?.scrubScheduledAt || personRow.scrubScheduledAt.getTime() > now.getTime()) return "gone";
      const person = toPersonDto(personRow);
      const facts = await loadFacts(tx, companyId, person);
      if (isBlocked(deletionBlockers(facts))) return "blocked";
      const request = await findScrubRequest(tx, companyId, person.id);
      const source = bySystem(CHANGE_PROCESSES.scheduledScrub, request?.scrubRequestedBy ?? undefined);
      await executeDeletion(tx, { companyId, person, mode: "scrubbed", source, now });
      return "scrubbed";
    });
    if (outcome === "blocked") log.warn({ userId: id, companyId }, "scheduled_scrub_blocked");
    return outcome;
  } catch (err) {
    log.error({ userId: id, companyId, err }, "scheduled_scrub_failed");
    return "failed";
  }
}


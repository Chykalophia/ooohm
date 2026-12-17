import "server-only";
import type { Transaction } from "@/db/types";
import type { ChangeSource } from "@/domain/change-source";
import {
  ADMIN_EVENT_TYPES,
  type DepartmentEventPayload,
  type Unattributed,
  type UserDeletedPayload,
} from "@/domain/events";
import {
  currentNameIsOwnChoice,
  type DeletionMode,
  formerNamesSetByOthers,
  nameInUse,
  personRedactions,
  tombstoneEmail,
  tombstoneName,
} from "@/modules/people/domain/person-deletion";
import { recordChange } from "@/modules/audit/read-model";
import { clearDepartmentsManagedBy } from "@/modules/organisation/read-model";
import {
  clearManagerOf,
  deleteAllowancesOf,
  deleteAuditAbout,
  deleteLeaveRequestsOf,
  deleteSignInOf,
  listAccountAudit,
  listCompanyLabels,
  listOtherNames,
  withdrawPendingRequestsOf,
  writeTombstone,
} from "@/modules/people/infrastructure/drizzle-person-deletion.repository";
import type { PersonRow } from "@/modules/people/infrastructure/drizzle-users.repository";
import { redactStoredMentions } from "./admin-people-redaction";

/** What one delete did, as its audit row records it (`after.counts`). Counts only: never a name or email. */
export interface DeletionCountsDone {
  leaveRequestsDeleted: number;
  allowancesDeleted: number;
  auditEntriesDeleted: number;
  sessionsDeleted: number;
  accountsDeleted: number;
  verificationsDeleted: number;
  calendarFeedsDeleted: number;
  /** Their own requests still pending, withdrawn when records are kept (a scrub deletes them). */
  pendingRequestsWithdrawn: number;
  eventsRedacted: number;
  deliveriesRedacted: number;
  deliveriesFailed: number;
  importRunsRedacted: number;
  auditEntriesRedacted: number;
  notesRedacted: number;
  /** API key names, webhook descriptions and catalog names that mentioned them. */
  settingsRedacted: number;
}

/**
 * How far the person's names can be trusted for free text, from the audit rows about their
 * account: the names someone else gave them before their current one (an admin, a sync,
 * an import, the invite), most recent first, never one they chose themselves (see
 * `formerNamesSetByOthers`); and whether their current name is their own choice (see
 * `currentNameIsOwnChoice`). Read inside `tx` before a scrub removes those audit rows.
 */
async function nameHistoryOf(tx: Transaction, companyId: string, person: PersonRow) {
  const rows = await listAccountAudit(tx, companyId, person.id);
  return { formerNames: formerNamesSetByOthers(rows, person), currentNameIsOwnChoice: currentNameIsOwnChoice(rows, person, person.name) };
}

/** A department manager is kept through deactivation (approvals skip them), but a
 * tombstone managing a department would still be named on it, so it is cleared here.
 * Nobody is re-routed: an inactive manager already approves nothing. */
async function clearManagedDepartments(tx: Transaction, companyId: string, person: PersonRow, source: ChangeSource): Promise<void> {
  for (const department of await clearDepartmentsManagedBy(tx, companyId, person.id)) {
    await recordChange(tx, {
      source,
      audit: {
        companyId,
        action: ADMIN_EVENT_TYPES.departmentManagerChanged,
        entityType: "department",
        entityId: department.id,
        subjectUserId: null,
        before: { managerId: person.id },
        after: { managerId: null },
      },
      event: {
        companyId,
        type: ADMIN_EVENT_TYPES.departmentManagerChanged,
        payload: { departmentId: department.id, name: department.name, managerId: null, maxOff: department.maxOff } satisfies Unattributed<DepartmentEventPayload>,
      },
    });
  }
}

/** What a delete removes besides the sign-in, and what it needs to redact the rest. */
async function removeRecords(tx: Transaction, companyId: string, person: PersonRow, mode: DeletionMode, now: Date) {
  let leaveRequestsDeleted = 0;
  let allowancesDeleted = 0;
  let auditEntriesDeleted = 0;
  let pendingRequestsWithdrawn = 0;
  let formerNames: string[] = [];
  let ownChoice = false;
  let namesInUse: string[] = [];
  let labels: string[] = [];
  if (mode === "scrubbed") {
    ({ formerNames, currentNameIsOwnChoice: ownChoice } = await nameHistoryOf(tx, companyId, person));
    namesInUse = (await listOtherNames(tx, companyId, person.id)).map(nameInUse).filter((n): n is string => n !== null);
    labels = await listCompanyLabels(tx, companyId);
    leaveRequestsDeleted = await deleteLeaveRequestsOf(tx, companyId, person.id);
    allowancesDeleted = await deleteAllowancesOf(tx, person.id);
    auditEntriesDeleted = await deleteAuditAbout(tx, companyId, person.id);
  } else {
    // Their history stays, but a request still waiting would sit in Approvals for someone
    // who is gone, and hold up deleting its approver. The one `user.deleted` row counts it.
    pendingRequestsWithdrawn = await withdrawPendingRequestsOf(tx, companyId, person.id, now);
  }
  const redactions = personRedactions(person, mode, formerNames, namesInUse, labels, { currentNameIsOwnChoice: ownChoice });
  return { leaveRequestsDeleted, allowancesDeleted, auditEntriesDeleted, pendingRequestsWithdrawn, redactions };
}

/**
 * Carries out a delete inside `tx`, which must already hold the company lock and the
 * person's member lock, after the rules have passed. See the module comment for what
 * each mode removes. Writes the one `user.deleted` audit row and event last, attributed
 * to `source`.
 */
export async function executeDeletion(
  tx: Transaction,
  input: { companyId: string; person: PersonRow; mode: DeletionMode; source: ChangeSource; now: Date },
): Promise<{ tombstoneName: string; counts: DeletionCountsDone }> {
  const { companyId, person, mode, source, now } = input;
  const signIn = await deleteSignInOf(tx, person);
  // The rules refuse anyone who still manages people; this only keeps a race from
  // leaving someone reporting to a tombstone.
  await clearManagerOf(tx, companyId, person.id);
  await clearManagedDepartments(tx, companyId, person, source);

  const removed = await removeRecords(tx, companyId, person, mode, now);
  const redacted = await redactStoredMentions(tx, companyId, removed.redactions, now);

  const name = tombstoneName(person, mode);
  await writeTombstone(tx, companyId, person.id, { name, email: tombstoneEmail(person.id), mode, at: now });

  const counts: DeletionCountsDone = {
    leaveRequestsDeleted: removed.leaveRequestsDeleted,
    allowancesDeleted: removed.allowancesDeleted,
    auditEntriesDeleted: removed.auditEntriesDeleted,
    sessionsDeleted: signIn.sessions,
    accountsDeleted: signIn.accounts,
    verificationsDeleted: signIn.verifications,
    calendarFeedsDeleted: signIn.calendarFeeds,
    pendingRequestsWithdrawn: removed.pendingRequestsWithdrawn,
    ...redacted,
  };
  const payload: Unattributed<UserDeletedPayload> = { userId: person.id, mode, deletedAt: now.toISOString() };
  await recordChange(tx, {
    source,
    audit: {
      companyId,
      action: ADMIN_EVENT_TYPES.userDeleted,
      entityType: "user",
      entityId: person.id,
      subjectUserId: person.id,
      before: null,
      after: { mode, counts },
    },
    event: { companyId, type: ADMIN_EVENT_TYPES.userDeleted, payload },
  });
  return { tombstoneName: name, counts };
}

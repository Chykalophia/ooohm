import "server-only";
import type { Transaction } from "@/db/types";
import {
  type PersonRedaction,
  redactionNeedles,
  redactJson,
  redactJsonText,
  redactText,
  uniqueLabel,
} from "@/modules/people/domain/person-deletion";
import {
  listAdapterErrorsMentioning,
  listAuditMentioning,
  listDeliveriesMentioning,
  listDepartmentNamesLower,
  listEventsMentioning,
  listImportRunsMentioning,
  listNotesMentioning,
  listSettingLabelsMentioning,
  rewriteDelivery,
  setAdapterError,
  setAuditSnapshots,
  setEventPayload,
  setImportRunText,
  setNotes,
  setSettingLabel,
  supersedeAdapterAttempts,
} from "@/modules/people/infrastructure/drizzle-person-deletion.repository";

interface Scope {
  tx: Transaction;
  companyId: string;
  needles: ReturnType<typeof redactionNeedles>;
  redactions: PersonRedaction;
  now: Date;
}

async function redactEvents({ tx, companyId, needles, redactions, now }: Scope): Promise<number> {
  let count = 0;
  const redactedEvents: string[] = [];
  for (const event of await listEventsMentioning(tx, companyId, needles)) {
    const out = redactJson(event.payload, redactions);
    if (!out.changed) continue;
    await setEventPayload(tx, event.id, out.value);
    redactedEvents.push(event.id);
    count++;
  }
  await supersedeAdapterAttempts(tx, redactedEvents, now);
  return count;
}

async function redactDeliveries({ tx, companyId, needles, redactions, now }: Scope): Promise<{ redacted: number; failed: number }> {
  const done = { redacted: 0, failed: 0 };
  for (const d of await listDeliveriesMentioning(tx, companyId, needles)) {
    const excerpt = d.lastResponseExcerpt === null ? null : redactText(d.lastResponseExcerpt, redactions);
    const body = redactJsonText(d.body, redactions);
    if (body === null) {
      const fail = d.status === "pending";
      await rewriteDelivery(tx, d.id, { body: redactText(d.body, redactions), lastResponseExcerpt: excerpt, fail, at: now });
      if (fail) done.failed++;
      else done.redacted++;
      continue;
    }
    if (!body.changed && excerpt === d.lastResponseExcerpt) continue;
    await rewriteDelivery(tx, d.id, { body: body.text, lastResponseExcerpt: excerpt, fail: false, at: now });
    done.redacted++;
  }
  return done;
}

async function redactAdapterErrors({ tx, companyId, needles, redactions }: Scope): Promise<void> {
  for (const a of await listAdapterErrorsMentioning(tx, companyId, needles)) {
    const lastError = redactText(a.lastError ?? "", redactions);
    if (lastError !== a.lastError) await setAdapterError(tx, a.id, lastError);
  }
}

async function redactImportRuns({ tx, companyId, needles, redactions }: Scope): Promise<number> {
  let count = 0;
  for (const run of await listImportRunsMentioning(tx, companyId, needles)) {
    const report = redactJson(run.report, redactions);
    const counts = redactJson(run.counts, redactions);
    const sourceFileName = redactText(run.sourceFileName, redactions);
    if (!report.changed && !counts.changed && sourceFileName === run.sourceFileName) continue;
    await setImportRunText(tx, run.id, { report: report.value, counts: counts.value, sourceFileName });
    count++;
  }
  return count;
}

async function redactAuditSnapshots({ tx, companyId, needles, redactions }: Scope): Promise<number> {
  let count = 0;
  for (const row of await listAuditMentioning(tx, companyId, needles)) {
    const before = redactJson(row.before, redactions);
    const after = redactJson(row.after, redactions);
    if (!before.changed && !after.changed) continue;
    await setAuditSnapshots(tx, row.id, { before: before.value, after: after.value });
    count++;
  }
  return count;
}

async function redactNotes({ tx, companyId, needles, redactions }: Scope): Promise<number> {
  let count = 0;
  for (const r of await listNotesMentioning(tx, companyId, needles)) {
    const note = r.note === null ? null : redactText(r.note, redactions);
    const decisionNote = r.decisionNote === null ? null : redactText(r.decisionNote, redactions);
    if (note === r.note && decisionNote === r.decisionNote) continue;
    await setNotes(tx, r.id, { note, decisionNote });
    count++;
  }
  return count;
}

async function redactSettingLabels({ tx, companyId, needles, redactions }: Scope): Promise<number> {
  let count = 0;
  // Department names are unique per company (ignoring case): two that differ only by the
  // names replaced ("Team Ana Lima", "Team Ana Silva") get one label, numbered, rather
  // than a conflict that would fail the scrub every time.
  let departmentNames: Set<string> | null = null;
  for (const label of await listSettingLabelsMentioning(tx, companyId, needles)) {
    let text = redactText(label.text, redactions);
    if (text === label.text) continue;
    if (label.kind === "department") {
      departmentNames ??= new Set(await listDepartmentNamesLower(tx, companyId));
      departmentNames.delete(label.text.toLowerCase());
      text = uniqueLabel(text, departmentNames);
      departmentNames.add(text.toLowerCase());
    }
    await setSettingLabel(tx, label, text);
    count++;
  }
  return count;
}

/**
 * Replaces the person's name and email in everything stored that mentions them: outbox
 * payloads (and so what adapters are handed), webhook bodies and response excerpts, an
 * adapter's error text, import reports, the remaining audit snapshots, leave notes, and
 * the labels admins gave company settings (API key names, webhook descriptions,
 * department, leave type and holiday names).
 *
 * A webhook delivery whose body cannot be redacted safely (not JSON, or still holding the
 * email afterwards) is rewritten as plain text and, if still pending, stopped for good
 * (`failed`, `subject_deleted`), so it never sends their data. An attempt already in
 * flight with the old body or payload loses its outcome and runs again, redacted.
 */
export async function redactStoredMentions(tx: Transaction, companyId: string, redactions: PersonRedaction, now: Date) {
  const scope: Scope = { tx, companyId, needles: redactionNeedles(redactions), redactions, now };
  const eventsRedacted = await redactEvents(scope);
  const deliveries = await redactDeliveries(scope);
  await redactAdapterErrors(scope);
  const importRunsRedacted = await redactImportRuns(scope);
  const auditEntriesRedacted = await redactAuditSnapshots(scope);
  const notesRedacted = await redactNotes(scope);
  const settingsRedacted = await redactSettingLabels(scope);
  return {
    eventsRedacted,
    deliveriesRedacted: deliveries.redacted,
    deliveriesFailed: deliveries.failed,
    importRunsRedacted,
    auditEntriesRedacted,
    notesRedacted,
    settingsRedacted,
  };
}

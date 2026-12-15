import Link from "next/link";
import { formatInstantFull, formatInstantShort, formatShortDate } from "@/lib/format";
import { AUDIT_PAGE_SIZE, AUDIT_PAGE_SIZES, type AuditLogEntry, getAuditLog } from "@/modules/audit";
import { AdminShell } from "@/app/admin/admin-shell";
import { listHref, pagerLinks } from "@/app/_lib/paging";
import { PageSizeNav } from "@/components/navigation/page-size-nav";
import { Pager } from "@/components/navigation/pager";
import { type Column, DataTable } from "@/components/ui/data-table";
import { SelectField, TextField } from "@/components/ui/fields";
import { type ActiveFilter, TableToolbar } from "@/components/ui/table-toolbar";
import { cx, focusRing } from "@/components/ui/styles";
type Log = Awaited<ReturnType<typeof getAuditLog>>;
type Nav = Parameters<typeof AdminShell>[0]["nav"];

const PATH = "/admin/audit";
const ANYONE = { value: "", label: "Anyone" };

/** A cell value that narrows the log to itself when clicked: the action, or a person. */
const filterLink = cx("rounded-sm underline-offset-4 hover:underline", focusRing);

/** The audit log screen: filters, the table, the pager. */
export function AuditView({ log, nav, number }: { log: Log; nav: Nav; number: number }) {
  const { filters, timezone } = log;

  // What every link on the page carries: the filters, then the view (order, rows), each
  // only when it is not the default. A changed filter, order or size starts at page 1.
  const keep = {
    q: filters.query,
    action: filters.action,
    actor: filters.actorId,
    person: filters.subjectUserId,
    from: filters.from,
    to: filters.to,
  };
  const view = { order: log.oldestFirst ? "oldest" : undefined, size: log.size === AUDIT_PAGE_SIZE ? undefined : String(log.size) };
  const href = (change: Record<string, string | undefined>) => listHref(PATH, { ...keep, ...view, ...change });
  const filtered = Object.values(keep).some(Boolean);
  const pager = pagerLinks(PATH, log, number, { keep: { ...keep, ...view } });

  // People the pickers offer (not deleted): only they can be filtered on.
  const pickable = new Set(log.people.map((p) => p.id));
  const person = (id: string | null, name: string, filter: "actor" | "person") =>
    id && pickable.has(id) ? (
      <Link
        href={href({ [filter]: id })}
        className={filterLink}
        title={filter === "actor" ? `Only changes by ${name}` : `Only changes about ${name}`}
      >
        {name}
      </Link>
    ) : (
      name
    );
  const now = new Date();

  // What each row shows for its action and people, in its cells and when opened. An
  // action the pickers do not offer (from a newer version) is not a filter link.
  const filterable = new Set(log.actions.map((a) => a.value));
  const what = (e: AuditLogEntry) =>
    filterable.has(e.action) ? (
      <Link href={href({ action: e.action })} className={filterLink} title={`Only “${e.label}”`}>
        {e.label}
      </Link>
    ) : (
      e.label
    );
  const by = (e: AuditLogEntry) => (e.actorKind === "system" ? e.actorLabel : person(e.actorId, e.actorLabel, "actor"));
  const about = (e: AuditLogEntry) => (e.subjectName ? person(e.subjectUserId, e.subjectName, "person") : null);

  // The filters in force, as chips that each remove themselves.
  const nameOf = (id: string | undefined) => log.people.find((p) => p.id === id)?.label ?? "someone";
  const chip = (param: keyof typeof keep, label: string, value: string | undefined): ActiveFilter[] =>
    value ? [{ label, value, removeHref: href({ [param]: undefined }) }] : [];
  const active = [
    ...chip("q", "Search", filters.query),
    ...chip("action", "What", filters.action && log.actions.find((a) => a.value === filters.action)?.label),
    ...chip("actor", "Done by", filters.actorId && nameOf(filters.actorId)),
    ...chip("person", "About", filters.subjectUserId && nameOf(filters.subjectUserId)),
    ...chip("from", "From", filters.from && formatShortDate(filters.from)),
    ...chip("to", "To", filters.to && formatShortDate(filters.to)),
  ];
  const peopleOptions = log.people.map((p) => ({ value: p.id, label: p.label }));

  const columns: Column<AuditLogEntry>[] = [
    {
      header: (
        <Link
          href={href({ order: log.oldestFirst ? undefined : "oldest" })}
          className={cx("inline-flex items-center gap-1 rounded-sm hover:text-foreground", focusRing)}
          aria-label={`When: ${log.oldestFirst ? "oldest" : "newest"} first. Show ${log.oldestFirst ? "newest" : "oldest"} first.`}
        >
          When <span aria-hidden>{log.oldestFirst ? "↑" : "↓"}</span>
        </Link>
      ),
      sort: log.oldestFirst ? "ascending" : "descending",
      className: "w-40 text-muted tabular-nums",
      cell: (e) => (
        <time dateTime={e.at.toISOString()} title={formatInstantFull(e.at, timezone)} className="block truncate">
          {formatInstantShort(e.at, timezone, now)}
        </time>
      ),
    },
    {
      header: "What",
      className: "font-medium",
      cell: (e) => (
        <span className="block truncate" title={e.label}>
          {what(e)}
        </span>
      ),
    },
    {
      header: "About",
      hideOnPhone: true,
      className: "w-32",
      cell: (e) => (
        <span className="block truncate" title={e.subjectName ?? undefined}>
          {about(e) ?? <span className="text-muted">None</span>}
        </span>
      ),
    },
    {
      header: "By",
      hideOnPhone: true,
      className: "w-36",
      cell: (e) => (
        <span className={cx("block truncate", e.actorKind === "system" && "text-muted")} title={e.actorLabel}>
          {by(e)}
        </span>
      ),
    },
  ];

  return (
    <AdminShell nav={nav} section="audit" title="Audit log" description={`Every change. Times are in ${timezone.replaceAll("_", " ")}.`}>
      <DataTable
        caption={`Audit log, ${log.oldestFirst ? "oldest" : "newest"} first`}
        fixed
        toolbar={
          <TableToolbar
            label="Search and filter the audit log"
            path={PATH}
            search={{ name: "q", value: filters.query ?? "", placeholder: "Search changes and people" }}
            activeFilterCount={active.length - (filters.query ? 1 : 0)}
            active={active}
            clearHref={listHref(PATH, view)}
            keep={view}
            aside={
              <PageSizeNav
                sizes={AUDIT_PAGE_SIZES}
                current={log.size}
                href={(size) => href({ size: size === AUDIT_PAGE_SIZE ? undefined : String(size) })}
              />
            }
            filters={<AuditFilterFields filters={filters} actions={log.actions} peopleOptions={peopleOptions} />}
          />
        }
        empty={
          filtered ? "Nothing matches. Try fewer words or filters." : log.previous ? "Nothing on this page." : "Nothing has changed yet."
        }
        columns={columns}
        rows={log.entries}
        rowKey={(e) => e.id}
        rowLabel={(e) => `${e.label}, ${formatInstantShort(e.at, timezone, now)}`}
        detail={(e) => <AuditDetail entry={e} timezone={timezone} what={what(e)} by={by(e)} about={about(e)} />}
      />

      <Pager label="Audit log pages" links={pager} />
    </AdminShell>
  );
}

/** The filter fields in the toolbar: what, done by, about, from and to. */
function AuditFilterFields({
  filters,
  actions,
  peopleOptions,
}: {
  filters: Log["filters"];
  actions: Log["actions"];
  peopleOptions: { value: string; label: string }[];
}) {
  return (
    <>
      <SelectField
        size="sm"
        label="What"
        className="col-span-2 sm:col-span-1"
        name="action"
        defaultValue={filters.action ?? ""}
        options={[{ value: "", label: "Any change" }, ...actions]}
      />
      <SelectField size="sm" label="Done by" name="actor" defaultValue={filters.actorId ?? ""} options={[ANYONE, ...peopleOptions]} />
      <SelectField size="sm" label="About" name="person" defaultValue={filters.subjectUserId ?? ""} options={[ANYONE, ...peopleOptions]} />
      <TextField size="sm" label="From" type="date" name="from" defaultValue={filters.from ?? ""} />
      <TextField size="sm" label="To" type="date" name="to" defaultValue={filters.to ?? ""} />
    </>
  );
}

/**
 * Everything about one change, shown when its row opens: what in full (a phone cuts it
 * short in the row, and touch has no tooltip), the full time, who, about whom (with the
 * same filter links as the row, which a phone hides), and each field.
 */
function AuditDetail({
  entry: e,
  timezone,
  what,
  by,
  about,
}: {
  entry: AuditLogEntry;
  timezone: string;
  what: React.ReactNode;
  by: React.ReactNode;
  about: React.ReactNode;
}) {
  const facts: [string, React.ReactNode][] = [
    ["What", what],
    ["When", formatInstantFull(e.at, timezone)],
    ["By", by],
    ...(about ? [["About", about] as [string, React.ReactNode]] : []),
    [
      "Changes",
      e.changes.length > 0 ? (
        <ul className="space-y-0.5 break-words">
          {e.changes.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">No field changes recorded.</span>
      ),
    ],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[6rem_1fr]">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A canonical text description of the app's database schema, read from the system catalogs,
 * for the live drift check (fitness F15, ADR-0011; `scripts/describe-schema.mts`, run weekly by
 * `.github/workflows/live-drift.yml`). The check describes a database built from the committed
 * migrations and production the same way and fails on any difference.
 *
 * Why the catalogs and not `pg_dump --schema-only`: pg_dump takes an ACCESS SHARE lock on every
 * table it dumps, even schema-only, and that needs SELECT on each table, so its login could read
 * every row in production. The catalogs (and the `pg_get_*def` functions) are readable by any
 * login that can connect, so the check's login has no rights on a single table.
 *
 * Covered, for the `public` schema and `drizzle` (where the migrator records what it applied):
 * schemas; tables, views, materialized views, sequences, composite types, with their columns
 * (type, collation, not null, default, identity, generated), constraints, indexes (and
 * whether each is valid), row-level security policies, triggers, rules, extended statistics,
 * storage options and inheritance; enums with their labels in order; domains with their
 * constraints; functions and procedures with their definitions. Objects that belong to an
 * extension are left out (the host installs those, not a migration).
 *
 * Left out on purpose: owners and grants (roles differ by host; `src/db/role-grants.ts` sets the
 * grants on every migration run), comments, and whether row-level security is switched on for a
 * table, which `pnpm db:rls on|off` changes, not a migration (`pnpm db:rls status` reports it).
 * Other schemas (Neon's `neon_auth`, for one) are not the app's and are never read.
 */

/** One line of the description: `line` belongs to `object`, ordered by `section`, then `ord`, then text. */
export interface DescriptionRow {
  object: string;
  section: string;
  ord: number;
  line: string;
}

const APP_SCHEMAS = "('public', 'drizzle')";

/** Not created by an extension: `catalog` is the system catalog the object's row lives in. */
const notFromExtension = (catalog: string, oid: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = '${catalog}'::regclass AND e.objid = ${oid} AND e.deptype = 'e')`;

const RELATION_KIND = `CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view'
  WHEN 'm' THEN 'materialized view' WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'foreign table' WHEN 'c' THEN 'type' END`;
const RELATION = `${RELATION_KIND} || ' ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname)`;
/** The app's relations, as `c` (with its schema as `n`). */
const APP_RELATIONS = `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ${APP_SCHEMAS} AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'c') AND ${notFromExtension("pg_class", "c.oid")}`;

const TYPE = `CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range' WHEN 'm' THEN 'multirange'
  ELSE 'base type' END || ' ' || quote_ident(n.nspname) || '.' || quote_ident(t.typname)`;
/** The app's own types, as `t`: not a table's row type, not an array, not an extension's. */
const APP_TYPES = `pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname IN ${APP_SCHEMAS} AND t.typtype IN ('b', 'd', 'e', 'r', 'm') AND t.typrelid = 0
    AND NOT EXISTS (SELECT 1 FROM pg_type el WHERE el.oid = t.typelem AND el.typarray = t.oid)
    AND ${notFromExtension("pg_type", "t.oid")}`;

const relationLines = (section: string, select: string, from: string) =>
  `SELECT ${RELATION} AS object, '${section}' AS section, ${select} FROM ${from}`;

/** Each query returns `object`, `section`, `ord` (an int) and `line`. */
export const DESCRIPTION_QUERIES: readonly string[] = [
  `SELECT 'schema ' || quote_ident(n.nspname) AS object, '0 schema' AS section, 0 AS ord, '' AS line
     FROM pg_namespace n WHERE n.nspname IN ${APP_SCHEMAS}`,

  relationLines("0 relation", `0 AS ord, concat_ws(' ',
      CASE WHEN c.relpersistence = 'u' THEN 'unlogged' END,
      CASE WHEN c.reloptions IS NOT NULL THEN 'with (' || array_to_string(c.reloptions, ', ') || ')' END,
      CASE WHEN c.relispartition THEN 'partition ' || pg_get_expr(c.relpartbound, c.oid) END) AS line`, APP_RELATIONS),

  relationLines("0 relation", `1 AS ord, 'as ' || pg_get_viewdef(c.oid) AS line`, `${APP_RELATIONS} AND c.relkind IN ('v', 'm')`),

  relationLines("0 relation", `2 AS ord, 'inherits ' || i.inhparent::regclass::text AS line`,
    `pg_inherits i, ${APP_RELATIONS} AND c.oid = i.inhrelid`),

  relationLines("0 relation", `1 AS ord, format('as %s start %s increment %s min %s max %s cache %s%s', format_type(s.seqtypid, NULL),
      s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, CASE WHEN s.seqcycle THEN ' cycle' ELSE '' END)
    || coalesce((SELECT ' owned by ' || d.refobjid::regclass::text || '.' || quote_ident(a.attname)
       FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass
         AND d.deptype IN ('a', 'i') LIMIT 1), '') AS line`,
    `pg_sequence s, ${APP_RELATIONS} AND c.oid = s.seqrelid`),

  relationLines("1 column", `a.attnum::int AS ord, 'column ' || quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod)
    || CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation THEN ' collate ' || a.attcollation::regcollation::text ELSE '' END
    || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
    || CASE a.attgenerated WHEN 's' THEN ' generated always as (' || pg_get_expr(ad.adbin, ad.adrelid) || ') stored'
         WHEN 'v' THEN ' generated always as (' || pg_get_expr(ad.adbin, ad.adrelid) || ') virtual'
         ELSE coalesce(' default ' || pg_get_expr(ad.adbin, ad.adrelid), '') END
    || CASE a.attidentity WHEN 'a' THEN ' generated always as identity' WHEN 'd' THEN ' generated by default as identity' ELSE '' END
    AS line`,
    `pg_attribute a JOIN pg_type ty ON ty.oid = a.atttypid
     LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    , ${APP_RELATIONS} AND c.oid = a.attrelid AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind <> 'S'`),

  relationLines("2 constraint", `0 AS ord, 'constraint ' || quote_ident(co.conname) || ' ' || pg_get_constraintdef(co.oid) AS line`,
    `pg_constraint co, ${APP_RELATIONS} AND c.oid = co.conrelid`),

  relationLines("3 index", `0 AS ord, pg_get_indexdef(x.indexrelid) || CASE WHEN x.indisvalid THEN '' ELSE ' (invalid)' END AS line`,
    `pg_index x, ${APP_RELATIONS} AND c.oid = x.indrelid`),

  relationLines("4 policy", `0 AS ord, 'policy ' || quote_ident(p.polname)
    || CASE WHEN p.polpermissive THEN ' permissive' ELSE ' restrictive' END
    || ' for ' || CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE 'all' END
    || ' to ' || (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM (SELECT CASE WHEN g.oid = 0 THEN 'public'
         ELSE quote_ident(pg_get_userbyid(g.oid)) END AS name FROM unnest(p.polroles) AS g(oid)) r)
    || coalesce(' using (' || pg_get_expr(p.polqual, p.polrelid) || ')', '')
    || coalesce(' with check (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')', '') AS line`,
    `pg_policy p, ${APP_RELATIONS} AND c.oid = p.polrelid`),

  relationLines("5 trigger", `0 AS ord, pg_get_triggerdef(tg.oid)
    || CASE WHEN tg.tgenabled = 'O' THEN '' ELSE ' (enabled: ' || tg.tgenabled::text || ')' END AS line`,
    `pg_trigger tg, ${APP_RELATIONS} AND c.oid = tg.tgrelid AND NOT tg.tgisinternal`),

  relationLines("6 rule", `0 AS ord, pg_get_ruledef(ru.oid) AS line`,
    `pg_rewrite ru, ${APP_RELATIONS} AND c.oid = ru.ev_class AND ru.rulename <> '_RETURN'`),

  relationLines("7 statistics", `0 AS ord, pg_get_statisticsobjdef(st.oid) AS line`,
    `pg_statistic_ext st, ${APP_RELATIONS} AND c.oid = st.stxrelid`),

  `SELECT ${TYPE} AS object, '0 type' AS section, 0 AS ord,
     CASE WHEN t.typtype = 'd' THEN 'over ' || format_type(t.typbasetype, t.typtypmod)
       || CASE WHEN t.typnotnull THEN ' not null' ELSE '' END || coalesce(' default ' || t.typdefault, '') ELSE '' END AS line
   FROM ${APP_TYPES}`,

  `SELECT ${TYPE} AS object, '1 label' AS section,
     (row_number() OVER (PARTITION BY t.oid ORDER BY en.enumsortorder))::int AS ord, 'label ' || quote_literal(en.enumlabel) AS line
   FROM pg_enum en, ${APP_TYPES} AND t.oid = en.enumtypid`,

  `SELECT ${TYPE} AS object, '2 constraint' AS section, 0 AS ord,
     'constraint ' || quote_ident(co.conname) || ' ' || pg_get_constraintdef(co.oid) AS line
   FROM pg_constraint co, ${APP_TYPES} AND t.oid = co.contypid`,

  `SELECT CASE p.prokind WHEN 'a' THEN 'aggregate' WHEN 'p' THEN 'procedure' WHEN 'w' THEN 'window function' ELSE 'function' END
       || ' ' || quote_ident(n.nspname) || '.' || quote_ident(p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS object,
     '0 definition' AS section, 0 AS ord, CASE WHEN p.prokind = 'a' THEN '' ELSE pg_get_functiondef(p.oid) END AS line
   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ${APP_SCHEMAS} AND ${notFromExtension("pg_proc", "p.oid")}`,
];

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The description as text: objects in name order, each followed by its lines (indented), ordered
 * by section, then `ord`, then text. Code-point order, so the text never depends on a locale.
 */
export function formatSchemaDescription(rows: readonly DescriptionRow[]): string {
  const byObject = new Map<string, DescriptionRow[]>();
  for (const row of rows) byObject.set(row.object, [...(byObject.get(row.object) ?? []), row]);
  const out: string[] = [];
  for (const object of [...byObject.keys()].sort(byCodePoint)) {
    out.push(object);
    const lines = (byObject.get(object) ?? [])
      .filter((r) => r.line.trim() !== "")
      .sort((a, b) => byCodePoint(a.section, b.section) || a.ord - b.ord || byCodePoint(a.line, b.line));
    for (const { line } of lines) {
      line.trimEnd().split("\n").forEach((part, i) => out.push(`${i === 0 ? "  " : "    "}${part}`.trimEnd()));
    }
  }
  return out.length === 0 ? "" : `${out.join("\n")}\n`;
}

/** Runs one query and returns its rows (postgres.js or PGlite through `executeRows`). */
export type RunQuery = (query: string) => Promise<readonly Record<string, unknown>[]>;

function toRow(row: Record<string, unknown>): DescriptionRow {
  const { object, section, ord, line } = row;
  if (typeof object !== "string" || typeof section !== "string") throw new Error("A schema description query returned a row without object or section.");
  return { object, section, ord: Number(ord), line: typeof line === "string" ? line : "" };
}

/**
 * Describes the database `run` reaches. Call it inside a transaction: it empties `search_path`
 * for that transaction (as pg_dump does), so every name in a definition prints schema-qualified
 * and two databases print alike whatever their default search path.
 */
export async function describeSchema(run: RunQuery): Promise<string> {
  await run("SELECT set_config('search_path', '', true)");
  const rows: DescriptionRow[] = [];
  for (const query of DESCRIPTION_QUERIES) rows.push(...(await run(query)).map(toRow));
  return formatSchemaDescription(rows);
}

/**
 * `text` with every connection string replaced by `postgres://***`, and the password of `url`
 * (as written and percent-decoded) by `***`, so an error never prints a credential.
 */
export function maskConnectionStrings(text: string, url: string | undefined): string {
  let masked = text.replace(/postgres(?:ql)?:\/\/\S+/g, "postgres://***");
  const password = url ? passwordOf(url) : "";
  if (password.length >= 4) {
    for (const form of new Set([password, safeDecode(password)])) masked = masked.split(form).join("***");
  }
  return masked;
}

function passwordOf(url: string): string {
  try {
    return new URL(url).password;
  } catch {
    return "";
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

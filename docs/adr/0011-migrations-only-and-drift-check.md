# ADR-0011: Migrations-only schema changes with a drift check

- **Status:** Accepted (2026-12-21, by the owner), amended below
- **Date:** 2026-11-15

## Context

The reference's Supabase rule is "migrations only, `supabase db diff` in CI". OOOhm generates SQL with drizzle-kit
from `src/db/schema.ts` and commits it in `drizzle/`; Vercel's build runs `scripts/migrate.mts`. Nothing checks that
the committed migrations match the schema. There is no business logic in the database (no `plpgsql` functions or
triggers), only constraints.

## Decision

- CI runs `drizzle-kit generate` and fails if it would produce a new migration. This catches drift between
  `src/db/schema.ts` and the committed migrations and their snapshots only; it never looks at a live database.
- Live drift (someone editing Neon by hand) is a separate check, closer to `supabase db diff`: a scheduled job
  applies `drizzle/` to a fresh database, dumps both it and production with `pg_dump --schema-only`, and fails on a
  difference. It runs against Neon with a read-only role, not on every PR.
- The database keeps integrity: foreign keys, `CHECK` constraints, unique indexes and (if ADR-0004's option is taken)
  RLS. Workflows and branching rules stay in use cases. A trigger or function that branches on business state needs
  its own ADR.

## Consequences

- An edited schema without a migration can't merge.
- A hand edit to a live database is caught by the scheduled schema comparison, not by the PR check.

## Amendments (2026-12-21, as built)

- The CI check is `pnpm db:check-drift`, a step of the `checks` job: it runs `drizzle-kit generate` and fails on any
  change under `drizzle/`.
- The scheduled live comparison against Neon was not built yet on that date. It is now: see the next amendment.

## Amendments (2026-12-22, live comparison built)

- `.github/workflows/live-drift.yml` runs every Monday at 06:00 UTC and on demand. It applies `drizzle/` to a fresh
  Postgres of production's major version (`PG_MAJOR` at the top of the file), describes that database and production
  with `scripts/describe-schema.mts`, and fails with the difference as a diff. Until the secret `NEON_SCHEMA_READ_URL`
  exists it posts a notice and passes.
- **It reads the system catalogs, not `pg_dump --schema-only`.** pg_dump takes an `ACCESS SHARE` lock on every table
  it dumps, schema-only included, and that lock needs `SELECT` on the table (checked with pg_dump 18 against Postgres
  16: `permission denied for table __drizzle_migrations`; column-level `SELECT` does not satisfy it either). A login
  able to run pg_dump could therefore read every row in production. The catalogs and the `pg_get_*def` functions are
  readable by any login that can connect, so the check's login (`ooohm_schema_read`) has `CONNECT` and nothing else.
  Checked locally: with only `CONNECT` (no `USAGE` on any schema, no table rights, row-level security forced on the
  protected tables) it describes the whole schema and is refused any row.
- Compared, in `public` and `drizzle` (the migrator's table): tables, views, sequences and their columns,
  constraints, indexes, policies, triggers, rules and statistics; enums with their label order; domains; functions.
  Not compared: owners and grants (`src/db/role-grants.ts` sets the grants on every migration run), comments, objects
  that belong to an extension, other schemas (Neon's `neon_auth`), and whether row-level security is switched on,
  which `pnpm db:rls` changes rather than a migration.
- `tests/integration/schema-description.test.ts` runs the same queries on Postgres and PGlite on every pull request:
  two fresh databases describe alike, a hand-added column, index, constraint or dropped policy shows, and switching
  row-level security does not.

# ADR-0006: Privileged database access lives in src/server/admin

- **Status:** Accepted (2026-12-14, by the owner), amended below
- **Date:** 2026-11-15

## Context

The reference isolates the Supabase service-role client in `src/server/admin/` for webhooks and cron. OOOhm's
equivalent of a service-role key is the database owner's connection string: today the app, the worker, the cron
tick, migrations, the seed and the TimeOff import all use one role (`DATABASE_URL`, plus `DATABASE_URL_UNPOOLED` on
Neon for migrations).

## Decision

- Two roles: `ooohm_owner` (DDL; used by `scripts/migrate.mts`, `seed.mts`, `import-timeoff.mts`) and `ooohm_app`
  (DML only; no `UPDATE`/`DELETE` on `audit_log`; used by the app, the cron route and the worker).
- The owner connection is opened only from `src/server/admin/db.ts`, which dependency-cruiser allows only scripts to
  import. `env.ts` gets `DATABASE_ADMIN_URL`, **required whenever the database is a Postgres server** (Neon,
  docker-compose, any `postgres://` URL): startup and `scripts/migrate.mts` refuse to run without it.
- The one exception is embedded PGlite (`OOOHM_DB=embedded`): a single process owns the data directory and every
  connection is the same built-in superuser, so there is no second role to use. PGlite installs run with one handle
  and log that they do. This exception is recorded in ADR-0004 and in the A8 exit criteria.
- Never prefix a database URL or secret with `NEXT_PUBLIC_`; the CI bundle grep (F16) checks it.

## Amendments (A8)

- Three logins, not two: `ooohm_erasure` may change `audit_log` and is used only to erase a person's data (the
  deletion flow rewrites and deletes audit rows by design). `ooohm_app` cannot, once the erasure login exists.
- The owner login goes to the migrate step only, not to the app, where the host runs migrations as a separate step,
  so the app process never holds a login that can change the schema. In docker-compose the `migrate` service gets
  it as its own `DATABASE_URL` while the app gets `APP_DATABASE_URL`; elsewhere it is `DATABASE_ADMIN_URL`. On Vercel it does
  hold one; see the last amendment. It is **recommended, not required**, for one release: a missing one logs a warning in
  `pnpm db:migrate`. Making it required is a later, announced change.
- `src/server/admin/db.ts` is not needed: the owner login is only used by `scripts/migrate.mts` and
  `scripts/rls.mts` (`pnpm db:rls`), through `migrationUrl`.
  Seed and import write data and run as `ooohm_app`.
- Grants live in migration `0030` and `deploy/db/roles.sql`; tests: `tests/integration/database-roles.test.ts`.
- On Vercel the migrate step is the build (`vercel-build`), and Vercel has no build-only variables, so
  `DATABASE_ADMIN_URL` is a Production variable marked Sensitive and the app's runtime environment holds it too. The
  app parses it into its config (`migrationUrl`) but never opens a connection with it; only `scripts/migrate.mts` and
  `scripts/rls.mts` (`pnpm db:rls`) do. Accepted by the owner on 2026-12-21 over running migrations from a separate CI job;
  revisit if the app ever needs a second deploy target or the owner login gains more rights.

## Consequences

- A leaked app connection string (`DATABASE_URL`) can't drop tables or rewrite the audit log. On Vercel the app's
  environment also holds the owner URL (last amendment), so an attacker who can read the whole runtime environment
  gets it; that exposure is accepted.
- Neon: one extra role and env var on Vercel; docker-compose: a migration creates the role.
- Hosting docs (`docs/hosting.md`, `docs/deploy*.md`) gain one variable, required for Postgres deployments.
- PGlite installs keep one DDL-capable handle; their threat model is one machine, one process.

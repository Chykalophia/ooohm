import "server-only";
/**
 * The rights of the two database roles (ADR-0006), applied by every migration run.
 *
 * Migration 0030 applied them once, when it ran. A migration never runs twice, so roles
 * created afterwards (`deploy/db/roles.sql`, or a host's console, on an install that already
 * migrated) would get nothing from it, and an app pointed at `ooohm_app` would be refused
 * every query. `migrateDatabase` runs this after the migrations instead, every time, so the
 * next `pnpm db:migrate` (or deploy) grants whatever roles exist by then.
 *
 * Each role is granted only when it exists, so an install with neither role, or with only
 * `ooohm_app`, runs this as a no-op or a partial grant. `ooohm_app` loses UPDATE and DELETE
 * on `audit_log` only when `ooohm_erasure` exists to take that job. Run by the migrating
 * login, which owns the tables; when that is one of the two roles itself (no
 * DATABASE_ADMIN_URL on a split-role install) it skips that role's own grants, since a role
 * cannot grant itself rights, and still grants the other.
 *
 *   ooohm_app      the app, the worker and the cron route: data only, no DDL.
 *   ooohm_erasure  erasing a person's data: the same, plus change audit_log rows.
 */
export const ROLE_GRANTS_SQL = `DO $$
BEGIN
  IF current_user <> 'ooohm_app' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app') THEN
    GRANT USAGE ON SCHEMA public TO ooohm_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ooohm_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ooohm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ooohm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ooohm_app;
  END IF;
  IF current_user <> 'ooohm_erasure' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') THEN
    GRANT USAGE ON SCHEMA public TO ooohm_erasure;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ooohm_erasure;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ooohm_erasure;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ooohm_erasure;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ooohm_erasure;
  END IF;
  IF current_user <> 'ooohm_app'
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure')
     AND to_regclass('public.audit_log') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON public.audit_log FROM ooohm_app;
  END IF;
END
$$`;

/** Which of the two roles exist, as `migrateDatabase` found them. */
export interface RolesPresent {
  app: boolean;
  erasure: boolean;
}

export const ROLES_PRESENT_SQL = `select
  exists (select 1 from pg_roles where rolname = 'ooohm_app') as app,
  exists (select 1 from pg_roles where rolname = 'ooohm_erasure') as erasure`;

/**
 * What an operator must fix after a migration run, given which roles exist and whether the
 * app has an erasure login. With `ooohm_erasure` present, `ooohm_app` may no longer change
 * `audit_log`, so erasure without DATABASE_ERASURE_URL falls back to the app login and every
 * erasure (and the daily scheduled scrub) is refused.
 */
export function roleSetupProblems(roles: RolesPresent, erasureUrl: string | undefined): string[] {
  if (roles.app && roles.erasure && erasureUrl === undefined) {
    return [
      "The ooohm_erasure role exists, so ooohm_app may no longer change audit_log, but DATABASE_ERASURE_URL is not set: " +
        "erasing a person (and the daily scheduled scrub) will be refused. Set DATABASE_ERASURE_URL to the ooohm_erasure login " +
        "for the app and the worker (docs/hosting.md#database-roles).",
    ];
  }
  return [];
}

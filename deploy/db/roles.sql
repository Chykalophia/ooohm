-- Database roles for OOOhm (ADR-0006). Run once as the database owner, any time before or
-- after the first migration; it is safe to run again.
--
--   psql "$DATABASE_ADMIN_URL" -v app_password="'...'" -v erasure_password="'...'" -f deploy/db/roles.sql
--
-- ooohm_app       what DATABASE_URL logs in as (the app, the worker, the cron route): data only.
-- ooohm_erasure   what DATABASE_ERASURE_URL logs in as: the same, plus change audit_log rows,
--                 used only to erase a person's data. Leave out -v erasure_password to skip it
--                 and keep one app role that may change audit_log.
-- The owner (DATABASE_ADMIN_URL) runs migrations and is used by nothing else.
-- Passwords: URL-safe characters only (they go inside the connection URLs).
--
-- This only creates the logins. Their rights come from the migration run: run `pnpm db:migrate`
-- (or redeploy) as the owner afterwards, and it grants whichever roles exist then
-- (src/db/role-grants.ts). Only then point DATABASE_URL at ooohm_app.
\set ON_ERROR_STOP on

\if :{?app_password}
\else
  DO $$ BEGIN RAISE EXCEPTION 'Give the app login a password: -v app_password="''...''"'; END $$;
\endif

SELECT length(:app_password) = 0 AS app_password_empty \gset
\if :app_password_empty
  DO $$ BEGIN RAISE EXCEPTION 'The app login''s password is empty: give one with -v app_password="''...''"'; END $$;
\endif

SELECT format('CREATE ROLE ooohm_app LOGIN PASSWORD %L', :app_password)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app') \gexec

\if :{?erasure_password}
SELECT length(:erasure_password) = 0 AS erasure_password_empty \gset
\if :erasure_password_empty
  DO $$ BEGIN RAISE EXCEPTION 'The erasure login''s password is empty: give one, or leave out -v erasure_password'; END $$;
\endif
SELECT format('CREATE ROLE ooohm_erasure LOGIN PASSWORD %L', :erasure_password)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') \gexec
\else
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') AS erasure_exists \gset
\if :erasure_exists
  \echo 'No erasure_password, but ooohm_erasure already exists and is left as it is: while it exists, ooohm_app may not change audit_log, so the app needs DATABASE_ERASURE_URL.'
\else
  \echo 'No erasure_password: skipping ooohm_erasure. ooohm_app keeps its right to change audit_log.'
\endif
\endif

\echo 'Roles ready. Now run pnpm db:migrate as the owner (or redeploy) to grant them their rights.'

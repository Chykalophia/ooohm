-- Database roles for OOOhm (ADR-0006). Run once as the database owner, any time before or
-- after the first migration; it is safe to run again.
--
--   psql "$DATABASE_ADMIN_URL" -v app_password="'...'" -v erasure_password="'...'" -f deploy/db/roles.sql
--
-- ooohm_app       what DATABASE_URL logs in as (the app, the worker, the cron route): data only.
-- ooohm_erasure   what DATABASE_ERASURE_URL logs in as: the same, plus change audit_log rows,
--                 used only to erase a person's data. Skip it to keep one app role that may
--                 change audit_log.
-- The owner (DATABASE_ADMIN_URL) runs migrations and is used by nothing else.
-- Passwords: URL-safe characters only (they go inside the connection URLs).
SELECT format('CREATE ROLE ooohm_app LOGIN PASSWORD %L', :app_password)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app') \gexec
SELECT format('CREATE ROLE ooohm_erasure LOGIN PASSWORD %L', :erasure_password)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') \gexec

-- The same grants as migration 0030, for tables that already exist when the roles are added.
GRANT USAGE ON SCHEMA public TO ooohm_app, ooohm_erasure;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ooohm_app, ooohm_erasure;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ooohm_app, ooohm_erasure;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ooohm_app, ooohm_erasure;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ooohm_app, ooohm_erasure;
DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON public.audit_log FROM ooohm_app;
  END IF;
END
$$;

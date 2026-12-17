-- Grants for the two-login model (ADR-0006). Roles are created outside the migration (they
-- carry passwords: deploy/db/roles.sql, or your host's console), so this does nothing on an
-- install that has not created them and runs the same grants again when they are added.
--   ooohm_app      the app, the worker and the cron route: data only, no DDL.
--   ooohm_erasure  erasing a person's data: the same, plus change audit_log rows.
-- With both present, ooohm_app loses UPDATE and DELETE on audit_log: the log only grows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app') THEN
    GRANT USAGE ON SCHEMA public TO ooohm_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ooohm_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ooohm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ooohm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ooohm_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') THEN
    GRANT USAGE ON SCHEMA public TO ooohm_erasure;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ooohm_erasure;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ooohm_erasure;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ooohm_erasure;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ooohm_erasure;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_app')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ooohm_erasure') THEN
    REVOKE UPDATE, DELETE ON audit_log FROM ooohm_app;
  END IF;
END
$$;

# 05. Proposal: two database roles and row-level security (A8)

- **Status:** Approved by the owner and implemented in A8: the roles (`deploy/db/roles.sql`, `DATABASE_ADMIN_URL`,
  ADR-0006) and fail-closed RLS on six tables (migrations `0031` and `0032`, `DATABASE_RLS`, ADR-0004). Sections 1 and 2
  describe the code as it was when this was written; ADR-0004's amendments describe what shipped.
- **Decides:** whether ADR-0004 (RLS) and ADR-0006 (two roles) become *Accepted*, and in what shape.
- **Why it needs the owner:** it changes the security model and the deployment contract (a new required variable on
  every Postgres install). Per AGENTS.md these are human-only.

## 1. What the code does today

- One database role. `DATABASE_URL` is used by the app, the worker, the cron route, migrations, seed and import.
- Tenancy is `company_id` from the actor in every repository query; `tests/architecture/tenant-scoped-repositories.test.ts`
  and `tests/integration/tenancy.test.ts` (A8, PR #124) guard it.
- 25 tables. Company-scoped (carry `company_id`): departments, levels, leave_types, allowances, allowance_rules,
  holidays, leave_requests, leave_request_days, calendar_feed_tokens, audit_log, events_outbox, webhook_endpoints,
  webhook_deliveries, adapter_deliveries, api_keys, import_runs, email_templates, scheduled_jobs, and the company-owned
  columns on `user`. Not company-scoped: `installation`, `companies`, Better Auth's `session`, `account`,
  `verification`, `passkey`.
- State-changing work runs in `inTransaction(ctx, …)`. Many reads run on `ctx.db` outside a transaction.

## 2. Findings that shape the design

1. **The audit log is not append-only today, by design.** `deleteAuditAbout` and `setAuditSnapshots`
   (`src/modules/people/infrastructure/drizzle-person-deletion.repository.ts`) DELETE and UPDATE `audit_log` rows to
   honour a person's erasure (scrub/delete). ADR-0006's "no UPDATE/DELETE on `audit_log` for `ooohm_app`" would break
   erasure. See decision D3.
2. **Several paths have no actor company at the start.** Sign-in and session lookup (Better Auth), API-key lookup by
   hash, calendar-feed token lookup, the outbox worker (polls every company), the rollover and retention jobs. RLS
   keyed on `app.company_id` would return nothing for them.
3. **Reads outside a transaction.** A transaction-scoped `set_config(..., true)` only covers one transaction. Plain
   `ctx.db.select` calls would see no rows once RLS is on.
4. **PGlite** is a single superuser: it can't enforce either control. It stays the documented exception.

## 3. Options

### Roles (ADR-0006)

| | Option R1: two roles (as ADR-0006) | Option R2: do nothing |
|---|---|---|
| Effect | `ooohm_owner` runs DDL, migrate, seed, import; `ooohm_app` is DML only | One role, as today |
| Protects against | A leaked app connection string dropping tables or altering schema | Nothing extra |
| Cost | New required `DATABASE_ADMIN_URL` on every Postgres deploy; compose and Neon setup change; docs | None |

### RLS (ADR-0004)

| | Option S1: RLS everywhere | Option S2: RLS on the high-value tables only | Option S3: no RLS (tests only) |
|---|---|---|---|
| Scope | Every company-scoped table | `leave_requests`, `leave_request_days`, `allowances`, `audit_log`, `api_keys`, `webhook_endpoints` | None |
| Needs | Every query in a transaction that sets `app.company_id`; a separate bypass path for worker/auth/jobs | Same mechanism, fewer tables, fewer bypasses | The A8 static guard + integration test already merged |
| Catches | A forgotten `where company_id = …` | The same, on the tables that matter most | Same, but only in tests |
| Risk | Highest: any missed path silently returns zero rows | Medium | Lowest |

## 4. Recommendation

- **R1: yes.** It is cheap protection and the cost is one variable. It is independent of RLS and can ship first.
- **RLS: S2, behind a flag, after R1.** S1's risk is findings 2 and 3 above: a forgotten wrapper turns into "empty
  page", not an error. S2 limits that to tables where isolation matters most and lets us measure.
- **S3 is acceptable** if the owner prefers fewer moving parts: the merged guard already fails CI on an unscoped
  repository function. RLS is defence in depth, not the primary control.

## 5. Decisions needed from the owner

- **D1.** Adopt R1 (two roles on Postgres; PGlite keeps one handle)? Yes / no.
- **D2.** RLS: S1, S2 or S3?
- **D3.** `audit_log` and erasure. Options: (a) `ooohm_app` keeps UPDATE/DELETE on `audit_log` and the "append-only"
  guarantee is only app-level (weakest, no change to erasure); (b) move erasure to a narrow `SECURITY DEFINER`
  function `erase_person_audit(company, user)` owned by `ooohm_owner`, `ooohm_app` gets INSERT/SELECT only on
  `audit_log` (strongest, but puts erasure logic in the database, which ADR-0011 discourages); (c) a third role used
  only by the erasure job. Recommendation: (c).
- **D4.** Deployment contract: `DATABASE_ADMIN_URL` required for every `postgres://` URL, with startup refusing to run
  without it (ADR-0006), or optional with a loud warning for one release. This is a breaking change for self-hosters.

## 6. Plan if approved (each step its own PR, behaviour unchanged for users)

1. **Roles.** `src/server/admin/db.ts` (owner handle, importable only by scripts via a depcruise rule),
   `DATABASE_ADMIN_URL` in `env.ts`, `.env.example`, both compose files, `docs/hosting.md`, `docs/deploy.md`. A
   migration creates `ooohm_app` and its grants idempotently (no password in SQL; role creation in the init step).
   Test: integration connects as `ooohm_app` and asserts `CREATE TABLE` fails (Postgres run only; skipped on PGlite).
2. **Erasure role/function** per D3, with a test that erasure still passes and that `ooohm_app` cannot UPDATE/DELETE
   `audit_log` otherwise.
3. **Tenant context.** `inTransaction` sets `app.company_id` with `set_config(..., true)`; a `withCompany(ctx, fn)`
   helper for reads; a named bypass for auth, API-key and feed-token lookup, the worker and jobs, each listed and
   tested. This step ships with RLS still off.
4. **RLS migration** for the chosen tables: enable and force, explicit per-operation policies. `tests/integration/rls.test.ts`
   as in `03-phased-plan.md` (sees A not B; no setting sees nothing). Gated by a setting so it can be disabled.
5. **Measure** transaction overhead on the integration suite before turning it on by default.

## 7. Not covered here

Playwright journeys and burn-down of the 36 ESLint size suppressions are separate A8 work and need no security
decision; they can proceed independently.

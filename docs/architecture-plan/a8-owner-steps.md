# A8: what is left for the owner

The A8 exit criteria (`03-phased-plan.md`, "Exit criteria = full compliance") that code alone cannot close. Written on
2026-12-21. Each item is a setting or a decision for the owner. Sections 1, 2, 3 and 5 are done (2026-12-21 and
2026-12-22); the notes at the top of each say what was set.

## 1. Require the CI check on `main`

> **Done (2026-12-21).** "Protect main" now requires `checks` from GitHub Actions. The steps below are kept for
> reference.

`main`'s ruleset ("Protect main", id 26378374) asks for a pull request but requires no status check, so a red CI run
does not block a merge. The workflow's one job is named `checks` (`.github/workflows/ci.yml`), reported by the GitHub
Actions app (integration id 15368). It runs typecheck, lint, boundaries, cycles, knip, the schema drift check, unit,
component, embedded and Postgres integration tests (plain and with RLS forced), the build, the e2e journeys and the
bundle-secret check.

**In the browser:** Settings, Rules, Rulesets, "Protect main", tick **Require status checks to pass**, Add checks,
type `checks` and pick the one from GitHub Actions, then Save changes. Leave "Require branches to be up to date"
off unless you want every PR rebased before it merges.

**Or with `gh`** (this replaces the ruleset's rules, so it repeats the three it has today):

```bash
gh api -X PUT repos/Chykalophia/ooohm/rulesets/26378374 --input - <<'JSON'
{
  "name": "Protect main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "allowed_merge_methods": ["merge", "squash", "rebase"],
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_approving_review_count": 0,
        "required_review_thread_resolution": false
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "do_not_enforce_on_create": false,
        "required_status_checks": [{ "context": "checks", "integration_id": 15368 }]
      }
    }
  ]
}
JSON
```

Check it afterwards with `gh api repos/Chykalophia/ooohm/rulesets/26378374 --jq '.rules[].type'`: it should list
`required_status_checks`. `dev-v3` has no ruleset; the same rule there would stop a red PR before it reaches a release.

## 2. ADR statuses

> **Done (2026-12-21).** The owner accepted all 12, each as built: the ones built differently or partly carry an
> amendment recording what was built and what is still open.

0004 and 0006 were accepted earlier. For the other 12, how the code compares with the decision as written (checked 2026-12-21):

| ADR | Decision | As built |
| --- | --- | --- |
| 0001 | Modular monolith, Tier 3 for leave, approvals, balances | **Built as described.** 13 modules in `src/modules`, each with a README and `index.ts`. |
| 0002 | Manual composition root; `ids` on `ServiceContext`; a factory per Tier 3 module in `runtime.ts` | **Built differently.** `ServiceContext` and `ids` exist; there are no per-module factories (`leaveModule(ctx)`): use cases build their Drizzle adapters themselves. |
| 0003 | Use cases return `ServiceResult`; the throw path is removed in A8 | **Built for the pipeline.** Every use case a server action or `/api/v1` route calls returns it (66 application functions do), the action pipeline and API handler accept only a `ServiceResult`, so the throw path is gone, and an architecture test checks that each of those use cases returns its refusals as `err`. Reads pages call directly, the leave preview, jobs and Tier 3 domain functions still throw (ADR-0003 amendment). |
| 0005 | Identity in `src/server/identity/`; `cookieCache` off and pinned by a test; every action guarded | **Built differently.** `requireActor`/`currentUser` stay in `src/lib/auth.ts`. `cookieCache` is off; this PR adds the test that pins it (`tests/unit/auth-config.test.ts`). Actions are guarded (F6, tightened here). |
| 0007 | Keep `node:test`; RTL component tests; Playwright; fakes plus shared contract suites | **Built as described.** Contract suites run on the fake and on Drizzle for the allowance store and the approval context reader. |
| 0008 | No client data library; `useLeavePreview` in `modules/leave/ui` | **Built as described.** |
| 0009 | Module template; `index.ts` exports use cases, queries, DTOs, policies, never rows | **Built differently.** The folders exist, but each `index.ts` re-exports whole application files (`export *`), use cases return row types such as `LeaveRequestRow`, and F11's check (`no-rows-exported.test.ts`) came only in A8, with a baseline (section 4). No `src/shared/ui`: the UI kit stays in `src/components`. |
| 0010 | Tier 3 aggregates return the events they raise; every outbox write through `recordChange` | **Built differently.** Every outbox write does go through `recordChange`; aggregates do not return events (use cases build them). Leave event payloads are pinned by `tests/unit/modules/leave/events.contract.test.ts`. |
| 0011 | CI fails on schema drift; a scheduled live comparison against Neon | **Partly built.** This PR adds `pnpm db:check-drift` to CI (it was missing, and `pnpm db:generate` itself failed since `schema.ts` became server-only). The scheduled `pg_dump` comparison against Neon is not built. |
| 0012 | CI on every PR, required on `main`; baselines that shrink to empty | **Built, except "required".** CI runs everything listed and all three baselines are empty. Requiring it is item 1. |
| 0013 | Cache only with `cache()`; no data cache | **Built as described** (no code; nothing uses `unstable_cache` or `revalidate`). |
| 0014 | Infrastructure as code: investigate only | **Built as described** (nothing implemented). |

ADR-0000 is the template.

## 3. Neon: two logins, then row-level security

> **Done (2026-12-22).** Production connects as `ooohm_app` (`APP_DATABASE_URL`) and `ooohm_erasure`
> (`DATABASE_ERASURE_URL`), both pooled and both unprivileged; migrations still run as `neondb_owner`.
> `DATABASE_RLS=on` is set in Vercel Production and `pnpm db:rls on` enabled and forced RLS on every protected table,
> with no measurable change in page timings. The steps below are kept for reference and for undoing it.

From `docs/hosting.md#database-roles`. Each step can be checked before the next; stop at any step and production keeps
working as it does today.

1. **Create the roles as the owner, with SQL.** In the Neon SQL editor, signed in as the database owner
   (`neondb_owner`), run:

   ```sql
   CREATE ROLE ooohm_app LOGIN PASSWORD '<url-safe password>';
   CREATE ROLE ooohm_erasure LOGIN PASSWORD '<another url-safe password>';
   ```

   Do not create them in the Neon console: roles made there are added to `neon_superuser`. `deploy/db/roles.sql` does
   the same with checks, but its `\if` lines need `psql`, not the SQL editor. Then confirm neither is privileged:

   ```sql
   SELECT r.rolname, r.rolsuper, r.rolbypassrls,
          array(SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of
   FROM pg_roles r WHERE r.rolname IN ('ooohm_app', 'ooohm_erasure');
   ```

   Both rows should say `false`, `false`, `{}`. `pnpm db:rls status` (run locally with `DATABASE_ADMIN_URL` set to the
   owner's direct URL and `APP_DATABASE_URL` to the app's production login, which it checks) also reports whether that
   login is bound.
2. **Let a deploy grant the roles.** On Vercel the Neon integration owns `DATABASE_URL` and `DATABASE_URL_UNPOOLED`
   (both the owner, `neondb_owner`) and does not let them be edited. Leave them: migrations already run as the owner
   over `DATABASE_URL_UNPOOLED`, so `DATABASE_ADMIN_URL` is not needed here. Redeploy once: the build migrates first
   (`vercel-build`), and every migration run grants the roles that exist their rights (`src/db/role-grants.ts`).

   The owner login stays in the running app's environment, because the integration puts it there (ADR-0006,
   amendments). The app does not connect with it once `APP_DATABASE_URL` is set; only the migrate step and
   `pnpm db:rls` do.
3. **Switch the app's login.** Set `APP_DATABASE_URL` (Production, Sensitive) to `ooohm_app` on the **pooled** host
   (`-pooler` in the host name) and `DATABASE_ERASURE_URL` to `ooohm_erasure` (pooled). Redeploy. The app connects
   with `APP_DATABASE_URL`; `DATABASE_URL` stays the owner's, for migrations. Check: sign in, open Approvals and
   Reports, and see `/api/health` answer ok. From here the app login cannot change tables or rewrite `audit_log`.
   To undo, delete `APP_DATABASE_URL` and `DATABASE_ERASURE_URL` and redeploy.
4. **Measure read latency before RLS.** With RLS on, each read runs in its own short transaction that names its
   company: three extra round trips (begin, set the company, commit). Note a few page timings now (Home, Calendar,
   Approvals, Reports, from Vercel's logs or the browser) to compare with step 5.
5. **Turn RLS on.** Set `DATABASE_RLS=on` in Vercel and redeploy. Then, locally, with `DATABASE_ADMIN_URL` set to the
   owner's direct URL, `APP_DATABASE_URL` to the production `ooohm_app` URL, `DATABASE_RLS=on` and
   `BETTER_AUTH_URL=https://hr.cklph.dev`, run `pnpm db:rls on`. Set them in the shell, not a copied `.env`, whose
   localhost `DATABASE_URL` and `DATABASE_RLS=off` would make it check the wrong login or refuse. It refuses when the app's login
   is a superuser or has `BYPASSRLS`, and it switches RLS straight back off if the app does not answer ok on
   `/api/health` afterwards. Compare the page timings with step 4; `pnpm db:rls off` (then `DATABASE_RLS=off` and a
   redeploy) undoes it.

After step 5, migrations need the direct connection (they refuse the pooler), which steps 2 and 3 already provide.

## 4. A8 criteria still open in code

Found while closing the handoff's list; none blocks production.

- **Use cases returning `ServiceResult`** (exit criterion, ADR-0003): every one the pipeline and the API call (66 application functions do),
  and the pipeline's throw path is removed. Left throwing: reads pages call directly, the leave preview, jobs and
  Tier 3 domain functions.
- **No rows from `index.ts`** (F11, ADR-0009): closed. `tests/architecture/no-rows-exported.test.ts` checks every
  module entry against `.no-rows-exported-known.json`, which is now empty (135 entries burned down in #163 and #164).
- **Live schema drift** (F15, ADR-0011): closed. `.github/workflows/live-drift.yml` runs weekly against production
  with its read-only login (section 5).
- **RLS policies compare `company_id::text`** (review low, left as is): comparing as uuid would not make the policies
  use an index, because each policy is `company_id = … OR app.cross_company <> ''`, and an `OR` with a non-column arm
  cannot be an index condition. Reads already filter on `company_id` themselves, which is what uses the index, so the
  change would save only a per-row cast. A malformed `app.company_id` already fails closed (no rows, no error); this PR
  adds a test for that.

## 5. Neon: a login for the live schema drift check

> **Done (2026-12-22).** `ooohm_schema_read` exists with `CONNECT` only, its direct (unpooled) URL is the
> `NEON_SCHEMA_READ_URL` repository secret, production reports Postgres 18 (matching `PG_MAJOR`), and the first run
> passed: "Production's schema matches the committed migrations (701 lines compared)." The steps below are kept for
> reference.

`.github/workflows/live-drift.yml` (F15, ADR-0011) compares production's schema every Monday at 06:00 UTC with what
the committed migrations build, and fails on any difference. It reads production with its own login, which has no
rights on any table: it only connects and reads the system catalogs, where Postgres keeps the schema. Until the
secret below exists, each run posts a notice ("Live schema drift skipped") and passes.

Not `pg_dump --schema-only`: pg_dump locks every table it dumps, and that lock needs `SELECT` on each one, so a
pg_dump login could read every row in production. This was checked locally on 2026-12-22: a login with `CONNECT`,
`USAGE` on both schemas and nothing else was refused by pg_dump (`permission denied for table`), while the check's
own script, as a login with only `CONNECT` (no `USAGE` on any schema, row-level security forced on the protected
tables), described the whole schema and could not read a single row.

1. **Create the login as the owner, with SQL.** In the Neon SQL editor, signed in as `neondb_owner`, run (a long
   random password: Neon refuses weak ones, and letters and digits keep it URL-safe, e.g. `openssl rand -hex 24`):

   ```sql
   CREATE ROLE ooohm_schema_read LOGIN PASSWORD '<url-safe password>';
   GRANT CONNECT ON DATABASE neondb TO ooohm_schema_read;
   ```

   Nothing else: no `USAGE` on a schema and no table rights (it needs neither). As in section 3, create it with SQL,
   not in the Neon console, whose roles join `neon_superuser`. Then confirm it is unprivileged and can read no table:

   ```sql
   SELECT r.rolsuper, r.rolbypassrls,
          array(SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of,
          (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p', 'v', 'm')
              AND has_table_privilege(r.oid, c.oid, 'SELECT')) AS readable_tables
   FROM pg_roles r WHERE r.rolname = 'ooohm_schema_read';
   ```

   It should say `false`, `false`, `{}`, `0`.
2. **Add its URL as a repository secret.** In Neon, Connect, pick the role `ooohm_schema_read` and turn connection
   pooling **off**, so the host has no `-pooler` (the check runs in one transaction on a direct connection). In
   GitHub: Settings, Secrets and variables, Actions, New repository secret, name `NEON_SCHEMA_READ_URL`, value that
   URL. Or `gh secret set NEON_SCHEMA_READ_URL`, which asks for the value, so it stays out of your shell history.
3. **Match the Postgres version.** In the SQL editor run `SHOW server_version;`. If its major version is not 18,
   change `PG_MAJOR` at the top of `.github/workflows/live-drift.yml` to it (a run against another major fails and
   says so).
4. **Run it once.** Actions, "Live schema drift", Run workflow (or `gh workflow run live-drift.yml`). A pass prints
   "Production's schema matches the committed migrations". A difference fails the run with a diff in the log and the
   run's summary: `-` lines exist only in the migrations, `+` lines only in production. GitHub emails a failed
   scheduled run to whoever last changed the workflow's schedule.

What it ignores, on purpose: owners and grants (the migrate step sets them), comments, other schemas (`neon_auth`),
extensions, and whether row-level security is on (section 3, step 5, switches that; `pnpm db:rls status` reports
it). A run in the minutes between a merge to `main` and the production deploy's migrations would report the new
migration as missing; run it again once the deploy is done.

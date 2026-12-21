# A8: what is left for the owner

The A8 exit criteria (`03-phased-plan.md`, "Exit criteria = full compliance") that code alone cannot close. Written on
2026-12-21. Nothing here has been changed in GitHub, Vercel or Neon: each item is a setting or a decision for the owner.

## 1. Require the CI check on `main`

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

0004 and 0006 are accepted. For the other 12, how the code compares with the decision as written (checked 2026-12-21):

| ADR | Decision | As built |
| --- | --- | --- |
| 0001 | Modular monolith, Tier 3 for leave, approvals, balances | **Built as described.** 13 modules in `src/modules`, each with a README and `index.ts`. |
| 0002 | Manual composition root; `ids` on `ServiceContext`; a factory per Tier 3 module in `runtime.ts` | **Built differently.** `ServiceContext` and `ids` exist; there are no per-module factories (`leaveModule(ctx)`): use cases build their Drizzle adapters themselves. |
| 0003 | Use cases return `ServiceResult`; the throw path is removed in A8 | **Partly built.** 6 use cases return it (submit, cancel, add for, remove for, decide, rename self); the rest still throw `DomainError`, and the action pipeline and API handler still accept both. This PR brands results so only `ok()`/`err()` values unwrap. |
| 0005 | Identity in `src/server/identity/`; `cookieCache` off and pinned by a test; every action guarded | **Built differently.** `requireActor`/`currentUser` stay in `src/lib/auth.ts`. `cookieCache` is off; this PR adds the test that pins it (`tests/unit/auth-config.test.ts`). Actions are guarded (F6, tightened here). |
| 0007 | Keep `node:test`; RTL component tests; Playwright; fakes plus shared contract suites | **Built as described.** Contract suites run on the fake and on Drizzle for the allowance store and the approval context reader. |
| 0008 | No client data library; `useLeavePreview` in `modules/leave/ui` | **Built as described.** |
| 0009 | Module template; `index.ts` exports use cases, queries, DTOs, policies, never rows | **Built differently.** The folders exist, but each `index.ts` re-exports whole application files (`export *`), use cases return row types such as `LeaveRequestRow`, and F11's check (`no-rows-exported.test.ts`) was never written. No `src/shared/ui`: the UI kit stays in `src/components`. |
| 0010 | Tier 3 aggregates return the events they raise; every outbox write through `recordChange` | **Built differently.** Every outbox write does go through `recordChange`; aggregates do not return events (use cases build them). Leave event payloads are pinned by `tests/unit/modules/leave/events.contract.test.ts`. |
| 0011 | CI fails on schema drift; a scheduled live comparison against Neon | **Partly built.** This PR adds `pnpm db:check-drift` to CI (it was missing, and `pnpm db:generate` itself failed since `schema.ts` became server-only). The scheduled `pg_dump` comparison against Neon is not built. |
| 0012 | CI on every PR, required on `main`; baselines that shrink to empty | **Built, except "required".** CI runs everything listed and all three baselines are empty. Requiring it is item 1. |
| 0013 | Cache only with `cache()`; no data cache | **Built as described** (no code; nothing uses `unstable_cache` or `revalidate`). |
| 0014 | Infrastructure as code: investigate only | **Built as described** (nothing implemented). |

ADR-0000 is the template.

## 3. Neon: two logins, then row-level security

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
   owner's direct URL and `DATABASE_URL` to the app's production login, which it checks) also reports whether that
   login is bound.
2. **Set `DATABASE_ADMIN_URL`** to the owner's **direct** (non-pooler) connection string, then redeploy. The build
   migrates first (`vercel-build`), and every migration run grants the roles that exist their rights
   (`src/db/role-grants.ts`). The build log should not warn about a missing role.

   **Decide first where this login lives.** ADR-0006 says the owner login is set "for the migrate step only, not on the
   app". On Vercel the migrate step is the build, and Vercel has no build-only variables: a Production variable is
   also in every function's environment. No code path reads it at run time (only `scripts/migrate.mts`, through
   `migrationUrl`), but the running app would hold a login that can change the schema. Two ways:

   - **A. Vercel variable, marked Sensitive** (works today, no code change). Accept the gap above and record it as an
     amendment to ADR-0006.
   - **B. Migrate outside Vercel** (keeps ADR-0006 as written). Store the owner URL only as a GitHub Actions secret, run
     `pnpm db:migrate` in a job on pushes to `main`, with both `DATABASE_URL` and `DATABASE_ADMIN_URL` set to that
     secret (the config needs `DATABASE_URL`), and drop the migrate step from `vercel-build`. Vercel's own Git deploy
     would race that job, so turn it off for `main` and deploy from the same workflow after the migration succeeds
     (a deploy hook or `vercel deploy --prod`). Needs a small code PR.

   Steps 3 to 5 wait for this choice: once `DATABASE_URL` is the app login, migrations need the owner login from
   somewhere. (Today the Neon owner URL already sits in Vercel as `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, so A is
   no worse than now; B is the stricter end state.)
3. **Switch the app's login.** Set `DATABASE_URL` to `ooohm_app` on the **pooled** host (`-pooler` in the host name)
   and `DATABASE_ERASURE_URL` to `ooohm_erasure` (pooled). Redeploy. (`DATABASE_URL_UNPOOLED` is only a fallback for
   migrations; with `DATABASE_ADMIN_URL` set it is not used.) Check: sign in, open Approvals and Reports, and see `/api/health` answer ok. From here the app login cannot
   change tables or rewrite `audit_log`.
4. **Measure read latency before RLS.** With RLS on, each read runs in its own short transaction that names its
   company: three extra round trips (begin, set the company, commit). Note a few page timings now (Home, Calendar,
   Approvals, Reports, from Vercel's logs or the browser) to compare with step 5.
5. **Turn RLS on.** Set `DATABASE_RLS=on` in Vercel and redeploy. Then, locally, with `DATABASE_ADMIN_URL` set to the
   owner's direct URL, `DATABASE_URL` to the production `ooohm_app` URL, `DATABASE_RLS=on` and
   `BETTER_AUTH_URL=https://hr.cklph.dev`, run `pnpm db:rls on`. Set them in the shell, not a copied `.env`, whose
   localhost `DATABASE_URL` and `DATABASE_RLS=off` would make it check the wrong login or refuse. It refuses when the app's login
   is a superuser or has `BYPASSRLS`, and it switches RLS straight back off if the app does not answer ok on
   `/api/health` afterwards. Compare the page timings with step 4; `pnpm db:rls off` (then `DATABASE_RLS=off` and a
   redeploy) undoes it.

After step 5, migrations need the direct connection (they refuse the pooler), which steps 2 and 3 already provide.

## 4. A8 criteria still open in code

Found while closing the handoff's list; none blocks production.

- **Use cases returning `ServiceResult`** (exit criterion, ADR-0003): 6 do. Moving the rest, then removing the
  pipeline's throw path, is its own series of PRs, module by module.
- **No rows from `index.ts`** (F11, ADR-0009): the check does not exist, and modules export row types. Needs DTOs per
  module first.
- **Live schema drift** (F15, ADR-0011): the scheduled comparison against Neon is not built.
- **RLS policies compare `company_id::text`** (review low, left as is): comparing as uuid would not make the policies
  use an index, because each policy is `company_id = … OR app.cross_company <> ''`, and an `OR` with a non-column arm
  cannot be an index condition. Reads already filter on `company_id` themselves, which is what uses the index, so the
  change would save only a per-row cast. A malformed `app.company_id` already fails closed (no rows, no error); this PR
  adds a test for that.

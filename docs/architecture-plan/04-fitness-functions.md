# 4. Fitness functions and CI

Every rule in the reference becomes an automated check. Each starts with a **baseline** of today's violations and
fails CI only on new ones (reference §28, the Packwerk approach). The baseline shrinks phase by phase until it is
empty at A8.

## 4.1 The checks

| # | Check | Tool | Added | Strict (empty baseline) by |
| --- | --- | --- | --- | --- |
| F1 | Domain imports nothing outside its domain (no `next/*`, `drizzle-orm`, `better-auth`, `node:*`) | dependency-cruiser + existing ESLint zone | A0 | A0 (0 today) |
| F2 | `src/app` never imports repositories, anything in `src/db` but its types, a database or auth SDK, or a module's `infrastructure/` | dependency-cruiser | A0 | A0 (1 accepted edge: the Better Auth mount route, ADR-0005) |
| F3 | Vendor SDKs only in infrastructure (`src/db`, `lib/auth`, `lib/auth-client`, `lib/mail/smtp`, repositories / `modules/*/infrastructure`, `server/identity`, `server/admin`, runtime; no blanket `src/lib` exemption) | dependency-cruiser | A0 | A0 (1 accepted edge, ADR-0005) |
| F4 | `no-circular: error` | dependency-cruiser; `pnpm madge` | A0 | A1 (empty baseline) |
| F5 | `import "server-only"` in every server file | `tests/architecture/server-only.test.ts` | A0 | A1 (empty baseline) |
| F6 | Every exported action in any `"use server"` module returns the authenticated pipeline's call (or binds it first and does only synchronous work after); no inline `"use server"` functions | `tests/architecture/actions-are-guarded.test.ts` | A0 | A0 (2 allow-listed token actions) |
| F7 | Every route handler authenticates or is on the public list | `tests/architecture/routes-are-guarded.test.ts` | A0 | A0 |
| F8 | Size limits: action/route file ≤ 100 lines; function ≤ 50 (server, domain, actions, routes); use-case file ≤ 500; `.tsx` function ≤ 150 | ESLint `max-lines`, `max-lines-per-function` | A0 (warn) | A7 (error) |
| F9 | Cross-module imports only through `@/modules/<m>` (`index.ts`) | dependency-cruiser `no-deep-import-from-outside`, `no-deep-import-across-modules` | A2 | A6 |
| F10 | Layers inside a module (`ui → application → domain`, `infrastructure → application/domain`) | dependency-cruiser `module-layers` | A2 | A6 |
| F11 | No module public entry (`index.ts`, `read-model.ts` and the other top-level files, `domain/index.ts`) exports a row type (`$inferSelect` / `$inferInsert`, or a `*Row` type from `infrastructure/`), a function whose signature uses one, a table, or anything from `infrastructure/`, through any re-export chain | `tests/architecture/no-rows-exported.test.ts` (TypeScript compiler API), baseline `.no-rows-exported-known.json` | A8 | after A8 (baseline shrinks module by module, ADR-0009 amendment) |
| F12 | `actions.ts` imports only `@/modules/*`, `@/app/_lib/*`, `zod` | dependency-cruiser | A7 | A7 |
| F13 | Event payloads match their recorded contracts | `tests/contracts/*` | A3 / A6 | A6 |
| F14 | Tenant isolation for every repository function | `tests/integration/tenancy.test.ts` | A8 | A8 |
| F15 | No drift between `schema.ts` and committed migrations (`drizzle-kit generate` produces nothing); no live Neon drift: production's schema equals what `drizzle/` builds, compared weekly from the system catalogs (not `pg_dump`, which needs `SELECT` on every table; ADR-0011, amendments) | `pnpm db:check-drift` (CI step); `.github/workflows/live-drift.yml` (weekly, `scripts/describe-schema.mts`; skipped until the `NEON_SCHEMA_READ_URL` secret exists); its queries are tested on every PR by `tests/integration/schema-description.test.ts` | A8 | A8 |
| F16 | No secret reaches the client bundle (`grep` `.next/static` for `BETTER_AUTH_SECRET`, `WEBHOOK_ENCRYPTION_KEY`, `CRON_SECRET` values set to sentinels in the CI build) | CI step | A0 | A0 |
| F17 | `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` in `src`, `tests` and `scripts` | `tsc -p tsconfig.src.json`, `tsc -p tsconfig.tests.json` (both in `pnpm typecheck`) | A8 | A8 |
| F18 | Better Auth `cookieCache` stays off unless an ADR says otherwise | `tests/unit/auth-config.test.ts` | A0 | A0 |

## 4.2 CI pipeline (A0)

`.github/workflows/ci.yml`, required on `main`:

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`
3. `pnpm lint` (includes the size warnings; errors from A7)
4. `pnpm arch` (dependency-cruiser with `--ignore-known`) (cycles are enforced here through the baseline); also `pnpm madge`, which has no baseline and must report 0
5. `pnpm test` (unit + `tests/architecture`)
6. `pnpm test:integration:embedded` (PGlite)
7. `pnpm test:integration` against a `postgres:18` service container
8. `pnpm build` with sentinel secrets, then the bundle-secret grep (F16)
9. From A7: component tests; from A8: Playwright on `pnpm start:embedded`, drift check

Vercel keeps deploying on merge; CI gates the merge.

## 4.3 Draft dependency-cruiser config

The A0 config, written against today's paths. A2 adds the module rules (F9, F10) and A6 removes the
`src/server/services` paths once they are gone.

```js
// .dependency-cruiser.cjs (draft)
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    {
      name: "domain-is-pure",
      comment: "Today's domain and the shared kernel import only each other and the shared Result type (reference §2, ADR-0003).",
      severity: "error",
      from: { path: "^src/(domain|shared/kernel)/" },
      to: { pathNot: ["^src/(domain|shared/kernel)/", "^src/shared/lib/result\\.ts$"] },
    },
    {
      name: "module-domain-is-pure",
      comment: "A module's domain imports only its own domain, the kernel and Result; never another module's domain. $1 is the module the import starts in.",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/domain/" },
      to: { pathNot: ["^src/modules/$1/domain/", "^src/shared/kernel/", "^src/shared/lib/result\\.ts$"] },
    },
    {
      name: "app-not-to-infrastructure",
      comment: "Pages, actions and routes call services/modules, never the database or the auth SDK (layer skipping).",
      severity: "error",
      from: { path: "^src/app/" },
      to: {
        path: ["^src/server/repositories/", "^src/modules/[^/]+/infrastructure/", "^src/db/", "node_modules/(drizzle-orm|postgres|@electric-sql|better-auth|nodemailer)/"],
        pathNot: "^src/db/types\\.ts$",
      },
    },
    {
      name: "components-not-to-server",
      severity: "error",
      from: { path: "^src/(components|shared/ui)/" },
      to: { path: ["^src/server/", "^src/db/", "^src/app/", "^src/modules/[^/]+/(application|infrastructure)/", "^src/lib/(env|auth)\\.ts$"] },
    },
    {
      name: "application-not-to-concrete-infrastructure",
      severity: "error",
      from: { path: "^src/(server/services|modules/[^/]+/application)/" },
      to: { path: ["^src/db/(index|connect)", "^src/lib/(env|auth|mail)", "node_modules/(nodemailer|better-auth|next|postgres|@electric-sql)/"] },
    },
    {
      name: "vendor-sdk-only-in-infrastructure",
      comment: "Only the named infrastructure files may import a vendor SDK; any other src/lib utility is checked.",
      severity: "error",
      from: {
        path: "^src/",
        pathNot: [
          "^src/db/",
          "^src/lib/(auth|auth-client)\\.ts$",
          "^src/lib/mail/smtp\\.ts$",
          "^src/server/(repositories/|runtime\\.ts$|admin/|identity/)",
          "^src/modules/[^/]+/infrastructure/",
        ],
      },
      to: { path: "node_modules/(nodemailer|better-auth|@better-auth|postgres|@electric-sql|drizzle-orm)/" },
    },
    // Added in A2. Two rules, because only `from.path` can capture a group: `$1` in `to` refers to the module the
    // import starts in, so a module's own layers stay reachable and every other module only through index.ts.
    // (Checked on a fixture tree with dependency-cruiser 16 before this plan was written.)
    // { name: "no-deep-import-from-outside", severity: "error",
    //   from: { path: "^src/", pathNot: "^src/modules/" },
    //   to: { path: "^src/modules/[^/]+/.+", pathNot: "^src/modules/[^/]+/index\\.ts$" } },
    // { name: "no-deep-import-across-modules", severity: "error",
    //   from: { path: "^src/modules/([^/]+)/" },
    //   to: { path: "^src/modules/[^/]+/.+", pathNot: ["^src/modules/$1/", "^src/modules/[^/]+/index\\.ts$"] } },
    // { name: "module-layers", ... }
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    includeOnly: "^(src|node_modules)",
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default", "types"] },
  },
};
```

## 4.4 Initial draft baseline measured on 2026-11-15

Measured with **exactly** the draft config above (dependency-cruiser 16, 395 modules, 2,111 dependencies, 8 reported
violations: 6 cycle edges and the one accepted auth-route edge, which two rules report).

| Rule | Violations |
| --- | ---: |
| `no-circular` | 5 cycles (6 edges reported) |
| `domain-is-pure` | 0 |
| `app-not-to-infrastructure` | 1 (`api/auth/[...all]` → `better-auth/next-js`, accepted, ADR-0005) |
| `components-not-to-server` | 0 |
| `application-not-to-concrete-infrastructure` | 0 |
| `vendor-sdk-only-in-infrastructure` | 1 (the same `api/auth/[...all]` edge; `lib/auth.ts` → `drizzle-orm` is allowed because the rule names `lib/auth.ts` as infrastructure) |
| `module-domain-is-pure` | 0 (no modules yet; checked on a fixture: `leave/domain` → `approvals/domain` is reported) |
| Informational: service → repository edges | 165 |
| Informational: service → service edges | 101 |
| Files without `server-only` under `src/server`, `src/db`, server `src/lib` | ~120 |
| Service functions > 50 lines | 25 |
| Action/route files > 100 lines | 2 |

### A0 baseline rechecked on 2026-12-12

With dependency-cruiser 16.10.4 and the committed `.dependency-cruiser.cjs`, the current tree scans **398 modules**
and **2,127 dependencies**. It reports **6 edges across 5 cycles**; the import boundary rules report no violations.
`.dependency-cruiser-known-violations.json` records those six cycle edges. The auth mount route now calls the app's
`authRouteHandlers` wrapper, so the earlier draft's direct vendor edge is no longer present.

### A1 baseline rechecked on 2026-12-13

`pnpm arch` reports no dependency violations (404 modules, 2,271 dependencies); the cycle baseline is empty.
`pnpm madge` reports no circular dependencies. The server-only fitness test passes with an empty allow-list.

### F11 baseline measured on 2026-12-22

`tests/architecture/no-rows-exported.test.ts` found 325 offending exports (ADR-0009, as amended). Most came from the
`read-model.ts` entries, which re-exported whole repository files with `export *`. Naming only the exports other code
uses removed 176, and DTOs for the holidays, API key and balances use cases removed 14 more, so
`.no-rows-exported-known.json` starts at 135: 90 repository exports still reached through `read-model.ts` (until A4 and
A5 replace them with ports) and 45 `index.ts` and `recording.ts` exports whose signatures carry `LeaveRequestRow`
(approvals, audit, leave) or the organisation and people rows. The file only shrinks: a
new offender fails the test, and so does a listed export that no longer offends, with a message naming the line to
remove. A second test runs the check on a fixture tree to prove it finds each kind of offender through re-export chains.

### How the initial baseline was measured

```bash
pnpm install --frozen-lockfile
npx dependency-cruiser@16 src -c .dependency-cruiser.cjs -T err      # rule counts
npx madge@8 --circular --extensions ts,tsx --ts-config tsconfig.json src
npx tsc --noEmit --noUncheckedIndexedAccess | grep -c "error TS"      # per flag
npx tsc --noEmit --exactOptionalPropertyTypes | grep -c "error TS"
# function lengths: TypeScript compiler API walk over src (function, arrow, method nodes), > 50 lines
for f in $(find src/server src/db src/lib -name '*.ts'); do grep -q server-only "$f" || echo "$f"; done
```

## 4.5 Keeping tooling light

Shopify's own retrospective warns boundary tooling can become the burden. So: one config file, no custom plugins,
every allow-list entry carries a one-line reason and an ADR or phase that removes it, and the architecture tests
are ordinary `node:test` files a person can read.

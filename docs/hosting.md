# Where OOOhm can run

OOOhm is one Next.js app over Postgres. It does not need a particular host: bring your own Postgres, use the Docker
compose files, use Vercel or a similar platform, or, for a small team on one machine, run it with no database server
at all. This page lists the supported setups and exactly what each one needs. How the pieces work inside is in
[architecture.md](architecture.md#hosting-database-and-background-modes).

## The three things every setup decides

**Database.** `DATABASE_URL` is any Postgres 15 or later: the compose `db` service, your own server, Neon, Supabase,
RDS. `sslmode` and the other parameters in the URL are honoured. Behind a *transaction* pooler (Neon's `-pooler`
host, Supabase on port 6543, PgBouncer in transaction mode) prepared statements must be off: OOOhm detects Neon and
Supabase and turns them off; for any other pooler set `DATABASE_POOLER=transaction`. When the URL is pooled, also set
`DATABASE_URL_UNPOOLED` to the direct URL: migrations use it. Or set `OOOHM_DB=embedded` for **embedded** Postgres
(PGlite, in the app's own process, data in `OOOHM_DATA_DIR`, default `./data/pglite`).

**Background work.** Events go out to webhooks (and adapters) with retries, and two jobs run daily (the year
rollover and retention). `OOOHM_BACKGROUND` says who does it:

| Mode | Who | Default where |
| --- | --- | --- |
| `worker` | A long-running `pnpm worker` process beside the app | Docker compose (set there), and anywhere not listed below |
| `inline` | The app, a few milliseconds after each change, after the response (Next's `after()`). Retries and the daily jobs still need a scheduler on `/api/cron/tick`, or embedded mode's own timer | Vercel (`VERCEL` is set), embedded mode |
| `cron` | Only `GET /api/cron/tick`, called by any scheduler with `Authorization: Bearer $CRON_SECRET` | never by default |

The cron route and `inline` work alongside a worker too: every claim is `SKIP LOCKED` or a compare-and-set, so nothing
is sent twice. The route refuses every call until `CRON_SECRET` (32+ characters, `openssl rand -hex 32`) is set.

**Migrations.** `pnpm db:migrate` applies pending migrations; it is safe to run on every start. Embedded mode also
migrates when the app starts.

## Database roles

On a Postgres server, run OOOhm with separate logins so a leaked app connection string cannot drop tables or rewrite
the audit log ([ADR-0006](adr/0006-privileged-database-access.md)):

| Login | Env var | Does |
| --- | --- | --- |
| Owner | `DATABASE_ADMIN_URL` (migrate step only) | Migrations: creates and alters tables |
| `ooohm_app` | `DATABASE_URL`, or `APP_DATABASE_URL` where an integration owns `DATABASE_URL` | Requests, the cron route, the worker: reads and writes data, no DDL |
| `ooohm_erasure` | `DATABASE_ERASURE_URL` (app and worker) | Only erasing a person's data: the one login besides the owner that may change `audit_log` rows |

In this order, on a new install or one that already runs:

1. Create the roles as the owner with [`deploy/db/roles.sql`](../deploy/db/roles.sql) (or in your host's console).
   Leave out `-v erasure_password` to skip `ooohm_erasure`.
2. Set `DATABASE_ADMIN_URL` to the owner's login and run `pnpm db:migrate` (or redeploy, which migrates). Every
   migration run grants whichever roles exist their rights, so roles added after the first install get them here.
   On a new install `DATABASE_URL` must be set too: point it at the owner's login for this step.
3. Only then point `DATABASE_URL` at `ooohm_app`, and `DATABASE_ERASURE_URL` at `ooohm_erasure` if you created it,
   for the app and the worker. With `ooohm_erasure` present the app login may no longer change `audit_log`, so
   erasing a person needs `DATABASE_ERASURE_URL`; `pnpm db:migrate` warns while it is missing.

**When a host's database integration owns `DATABASE_URL`** (Neon on Vercel sets it, and `DATABASE_URL_UNPOOLED`, to
the owner and does not let you change them), leave both as they are and set `APP_DATABASE_URL` to `ooohm_app` instead
(the pooled host). The app connects with `APP_DATABASE_URL`; migrations keep using the owner's `DATABASE_URL_UNPOOLED`,
so `DATABASE_ADMIN_URL` is not needed there. Step 2 is then a redeploy, which migrates and grants the roles.

Without `DATABASE_ADMIN_URL` or `APP_DATABASE_URL`, one login does everything, as before, and `pnpm db:migrate` says so. Without
`ooohm_erasure`, the app login keeps its right to change `audit_log`. Embedded PGlite is one process and one
superuser, so it keeps a single handle.

**Row-level security** (optional, [ADR-0004](adr/0004-tenancy-enforcement-without-supabase.md)): set `DATABASE_RLS=on`
for the app, the worker and the migrate step, restart them, then run `pnpm db:rls on` (as the owner, with
`BETTER_AUTH_URL` set to the app's address). Postgres then refuses every other company's rows on six tables, to the
app login, and to the owner unless the owner is a superuser or a `BYPASSRLS` role (Neon's owner role can be; FORCE
does not bind either). `on` checks two things first and refuses or undoes itself when either fails: that the
app's login is not a superuser or a `BYPASSRLS` role (neither is ever bound, so RLS would protect nothing; Neon's
owner role can be one, so use `ooohm_app`), and that the running app answers `/api/health` with ok once RLS is on (an
app still running without `DATABASE_RLS=on` answers 503, since its pages would come up empty). `--no-verify` skips
the app check, for an app that is not running yet. The check covers the web app only: a worker running without
`DATABASE_RLS=on` logs `row_level_security_on_but_app_unscoped` every five minutes instead.
From then on migrations need a direct connection (`DATABASE_URL_UNPOOLED` or `DATABASE_ADMIN_URL`): they refuse a
transaction pooler.
`status` shows it, `off` undoes it (set `DATABASE_RLS=off` after). Each read runs in a short transaction that names its
company, which adds three round trips to each read (begin, naming the company, commit); measure it on your database
before turning it on in production.
`pnpm db:seed` and `pnpm import:timeoff` name their own scope and work with it on.

## Setups

| Setup | Database | Background | Migrations | Backups | Email |
| --- | --- | --- | --- | --- | --- |
| **Docker compose on your server** ([deploy.md](deploy.md)) | The compose `db` service (Postgres 17) | `worker` service | `migrate` service on every `up` | `deploy/backup.sh` nightly (systemd timer), off-site with `OFFSITE_HOOK` | Any SMTP provider on 587 |
| **Node on a VM with systemd** | Any Postgres (local or managed) | Two units: `pnpm start` (or `node .next/standalone/server.js`) and `pnpm worker`, both `Restart=always` | `pnpm db:migrate` before starting the new version | `deploy/backup.sh` with `PG_DUMP='pg_dump -d "$DATABASE_URL"'` from a timer | Any SMTP provider |
| **Vercel + Neon or Supabase** ([deploy-vercel.md](deploy-vercel.md)) | Neon / Supabase pooled URL as `DATABASE_URL`, direct URL as `DATABASE_URL_UNPOOLED` | `inline` (default there) plus Vercel Cron on `/api/cron/tick` (`vercel.json`) | The `vercel-build` script, production deployments only | The provider's restore window, plus `deploy/backup.sh` against the direct URL from any machine | SendGrid's API (`MAIL_TRANSPORT=sendgrid`), or SMTP on 587 (Vercel blocks 25) |
| **Railway, Render or Fly** | The platform's Postgres, or any other | Either a second process (`pnpm worker`, `worker` mode, the default) or `OOOHM_BACKGROUND=inline` plus the platform's scheduler calling `/api/cron/tick` every few minutes | `pnpm db:migrate` as a release / pre-deploy command | The platform's backups, or `deploy/backup.sh` from a scheduled job | Any SMTP provider |
| **Embedded** (no database server) | PGlite in `./data/pglite` (`OOOHM_DATA_DIR`) | In the app: `inline` after each change, and its own timer every `OOOHM_TICK_INTERVAL_SECONDS` (30) for retries and the daily jobs | On every start | Copy the data directory while the app is stopped (a nightly timer that stops it, `tar`s `OOOHM_DATA_DIR`, and starts it again), keeping copies for your backup retention (30 days by default) | Any SMTP provider |

Embedded mode, from a checkout: `pnpm install`, `pnpm build`, then `pnpm start:embedded` with `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`, `WEBHOOK_ENCRYPTION_KEY`, `SEED_ADMIN_EMAIL` and the `SMTP_*` settings in `.env`. It migrates,
seeds the first admin and starts the app on port 3000 (`PORT`). Put a reverse proxy with HTTPS in front for anything
beyond a trial.

## Limits

- **Embedded is one process.** PGlite is Postgres in single-user mode inside the app, so the app is the only thing
  that may open the data directory: `pnpm worker`, `pnpm db:migrate`, `pnpm db:seed` and the import refuse (naming the
  process that holds it) while the app runs. Stop the app first. Database work is serialized, which is fine for a
  small team and not for a busy one. It does not run on Vercel or any host whose disk does not survive a restart, and
  it is not in the Docker image (`next start` from a checkout serves it). OOOhm has no built-in move from embedded to a
  Postgres server yet: if the team will grow, start on Postgres.
- **Vercel Hobby cron runs once a day**, at a time Vercel picks within the hour. With `inline` mode the webhooks of
  a change still go out within seconds; what waits for the daily cron is a *retry* after a failed delivery, and the
  daily jobs. On Pro, run it every five minutes: set `"schedule": "*/5 * * * *"` in `vercel.json`.
- **Rate limits are kept in memory** per process (the calendar feeds, the REST API and Better Auth's sign-in
  limits). They count per client only behind a proxy that `TRUSTED_PROXY_HOPS` names (see `.env.example`). With
  the default 0 each of the feed and API limits on failed lookups counts every client in one bucket of its own, Better Auth's sign-in limits are off
  (sign-in emails stay capped per address in the database), and the server logs `no_trusted_proxy` at start in
  production: put a proxy in front and set it for anything beyond a trial. One server counts exactly;
  on Vercel each instance counts on its own, so the limits are approximate there. Submitting leave is limited in
  the database and is exact everywhere.
- **Preview deployments share the production database** unless you stop them: see
  [deploy-vercel.md](deploy-vercel.md#2-keep-previews-away-from-the-production-database).

## Backups bound how long deleted data survives

When a person is deleted ([architecture.md](architecture.md#people-lifecycle-and-privacy-m8)), their data stays in every backup taken before, until that backup
is deleted. So backup retention bounds how long it survives, and the delete dialog tells admins that backups keep it for
the configured retention, 30 days by default. `deploy/backup.sh` keeps local backups at most `RETENTION_DAYS` days
(default 30) after each nightly run, and the documented off-site hook prunes its copies to the same limit. Some
companies must keep backups longer, so the script accepts any whole number of days; above 30 it warns on every run,
since the default people are told about no longer holds. Any other copy counts too: a provider's point-in-time restore
window (Neon's is part of the plan), Storage Box snapshots, whole-disk server backups. Keep each of them within the
same retention.

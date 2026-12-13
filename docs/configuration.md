# Configuration

OOOhm is configured through environment variables, read and validated in three places. App and worker settings are read through these readers only.

Known exceptions: `src/lib/log.ts` reads `LOG_LEVEL` itself; platform and runtime flags (`NODE_ENV`, `VERCEL`,
`NEXT_RUNTIME`, `NEXT_PHASE`) are read where they are needed (`src/db/connect.ts`, `src/db/index.ts`,
`src/instrumentation*.ts`); and the scripts in `scripts/` read their own inputs (`SEED_*`, `VERCEL_ENV`) and resolve the
database with `resolveDatabaseConfig`. Do not add new exceptions.

| Reader | Used by | What it holds |
| --- | --- | --- |
| `src/lib/env.ts` | The Next.js app | Everything the app needs: auth secret, URLs, database, mail, background tick, trusted proxy |
| `src/lib/worker-env.ts` | The outbox worker (`pnpm worker`) | Only the database, the webhook key, the dev-only webhook flags, the log level and the poll intervals. It never holds auth or mail secrets |
| `src/lib/integration-env.ts` | Both of the above | The shape of the variables they share (`WEBHOOK_ENCRYPTION_KEY`, `WEBHOOK_ALLOW_*`, `LOG_LEVEL`), plus helpers that trim values and treat `KEY=` as unset |

Database selection is parsed in `src/db/config.ts`, which both readers call.

## Adding a variable

1. Add it to the right reader's zod schema (a variable both processes need goes in `integrationEnvShape` in
   `src/lib/integration-env.ts`). Give it a default, or make the missing case fail with a clear message.
2. Document it, with a comment saying what it does and its default, in `.env.example` and, if production needs it,
   `.env.production.example`.
3. Pass it through in `docker-compose.yml`: the `app-env` anchor for the app, the `worker` service's `environment` if
   the worker reads it, and the `migrate` service if a script reads it (the `SEED_*` variables are passed there). The
   production file `deploy/docker-compose.prod.yml` lists `environment:` per service instead of using the anchor, so
   add it there too.
4. Set it in your own `.env` (and in the host's secret store for deployments: see `docs/deploy.md`,
   `docs/deploy-vercel.md`).

Values are trimmed on read, and an empty value counts as unset. Keep secrets out of the repository and out of logs.

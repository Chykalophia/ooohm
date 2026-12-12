# Configuration

OOOhm is configured through environment variables, read and validated in three places. Never read `process.env`
directly elsewhere.

| Reader | Used by | What it holds |
| --- | --- | --- |
| `src/lib/env.ts` | The Next.js app | Everything the app needs: auth secret, URLs, database, mail, background tick, trusted proxy |
| `src/lib/worker-env.ts` | The outbox worker (`pnpm worker`) | Only the database, the webhook key, the dev-only webhook flags, the log level and the poll intervals. It never holds auth or mail secrets |
| `src/lib/integration-env.ts` | Both of the above | The shape of the variables they share (`WEBHOOK_ENCRYPTION_KEY`, `WEBHOOK_ALLOW_*`, `LOG_LEVEL`), plus helpers that trim values and treat `KEY=` as unset |

Database selection is parsed in `src/db/config.ts`, which both readers call.

## Adding a variable

1. Add it to the right reader's zod schema (a variable both processes need goes in `integrationEnvShape` in
   `src/lib/integration-env.ts`). Give it a default, or make the missing case fail with a clear message.
2. Document it, with a comment saying what it does and its default, in `.env.example`.
3. Pass it through in `docker-compose.yml`: the `app-env` anchor for the app, and the `worker` service's
   `environment` if the worker reads it.
4. Set it in your own `.env` (and in the host's secret store for deployments: see `docs/deploy.md`,
   `docs/deploy-vercel.md`).

Values are trimmed on read, and an empty value counts as unset. Keep secrets out of the repository and out of logs.

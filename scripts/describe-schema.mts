/**
 * Prints the app's database schema as canonical text (`scripts/schema-description.mts`), for the
 * live drift check (fitness F15, ADR-0011): `.github/workflows/live-drift.yml` runs it on a
 * database built from the committed migrations and on production, then diffs the two.
 *
 *   DESCRIBE_DATABASE_URL=postgres://... tsx scripts/describe-schema.mts [--require-major <n>]
 *
 * The URL comes from the environment only, never an argument, so it cannot show up in a process
 * list or a log line. It needs no rights on any table: a login that can connect is enough
 * (`docs/architecture-plan/a8-owner-steps.md`, section 3). Everything runs in one read-only
 * transaction. `--require-major` refuses a server of another major version, whose catalog
 * functions may print the same schema differently. Errors are printed with every connection
 * string and the URL's password masked.
 */
import postgres from "postgres";
import { describeSchema, maskConnectionStrings } from "./schema-description.mts";

const USAGE = "Usage: DESCRIBE_DATABASE_URL=... describe-schema.mts [--require-major <n>]";
const args = process.argv.slice(2);
let requireMajor: number | undefined;
if (args.length === 2 && args[0] === "--require-major" && /^\d+$/.test(args[1] ?? "")) requireMajor = Number(args[1]);
else if (args.length > 0) {
  console.error(USAGE);
  process.exit(2);
}

const url = process.env.DESCRIBE_DATABASE_URL?.trim();
if (!url) {
  console.error(`DESCRIBE_DATABASE_URL is not set. ${USAGE}`);
  process.exit(2);
}

const client = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 60, idle_timeout: 5 });
try {
  const description = await client.begin("read only", async (tx) => {
    const [server] = await tx<{ major: number }[]>`select (current_setting('server_version_num')::int / 10000) as major`;
    if (requireMajor !== undefined && server?.major !== requireMajor) {
      throw new Error(
        `The database runs Postgres ${server?.major ?? "?"}, but the comparison is set up for Postgres ${requireMajor}. ` +
          "Set PG_MAJOR in .github/workflows/live-drift.yml to production's major version.",
      );
    }
    return describeSchema((query) => tx.unsafe(query));
  });
  process.stdout.write(description);
} catch (err) {
  console.error(maskConnectionStrings(`Could not describe the schema: ${err instanceof Error ? err.message : String(err)}`, url));
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function filesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(absolute) : /\.(ts|tsx|mts)$/.test(entry.name) ? [absolute] : [];
  });
}

// ADR-0005 (fitness F18): with Better Auth's session cookie cache on, getSession would trust a
// signed cookie for its lifetime, so a revoked session or a deactivated person would keep
// working until it expired. It is off by default; no code may configure it without a new ADR.
test("Better Auth's session cookie cache is never configured, so it stays off", () => {
  const configuring = filesBelow(path.join(process.cwd(), "src")).filter((file) => /\bcookieCache\b/.test(readFileSync(file, "utf8")));
  assert.deepEqual(configuring.map((file) => path.relative(process.cwd(), file)), []);
});

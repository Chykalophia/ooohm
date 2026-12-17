import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const folders = ["src", "scripts", "tests"];
const sourceFile = /\.(c|m)?tsx?$/;
// A static import, dynamic import or require whose path starts at the filesystem root.
const absoluteImport = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'](\/[^"']*)["']/g;

function filesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(absolute) : sourceFile.test(entry.name) ? [absolute] : [];
  });
}

/**
 * An import that names a path on one machine resolves there and nowhere else: every local
 * check passes, and the production build fails (worker-rls.test.ts once imported from a
 * developer's worktree, and `next build` type-checks tests too). Use `@/…` or a relative path.
 */
test("no file imports by an absolute filesystem path", () => {
  const failures = folders.flatMap((folder) =>
    filesBelow(path.join(root, folder)).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(absoluteImport)].map(
        (match) => `${path.relative(root, file).split(path.sep).join("/")}: ${match[1]}`,
      ),
    ),
  );
  assert.deepEqual(failures, [], "use an @/ alias or a relative path");
});

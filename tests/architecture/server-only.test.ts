import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = process.cwd();
const knownMissing = new Set<string>(JSON.parse(readFileSync(path.join(root, ".server-only-known-missing.json"), "utf8")));
const sharedLibFiles = new Set(["src/lib/auth-client.ts", "src/lib/brand-mark.ts", "src/lib/color.ts", "src/lib/dates.ts", "src/lib/format.ts"]);

function typeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return typeScriptFiles(absolute);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [absolute] : [];
  });
}

test("server files import server-only, with only the recorded baseline allowed", () => {
  const moduleDirs = existsSync(path.join(root, "src/modules"))
    ? readdirSync(path.join(root, "src/modules"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) =>
        ["application", "infrastructure"].map((layer) => path.join(root, "src/modules", entry.name, layer)).filter((dir) => existsSync(dir)),
      )
    : [];
  const files = [
    ...moduleDirs.flatMap(typeScriptFiles),
    ...typeScriptFiles(path.join(root, "src/server")),
    ...typeScriptFiles(path.join(root, "src/db")),
    ...typeScriptFiles(path.join(root, "src/lib")).filter((file) => !sharedLibFiles.has(path.relative(root, file).split(path.sep).join("/"))),
  ];
  const missing = files
    .filter((file) => {
      const sourceFile = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      return !sourceFile.statements.some((statement) =>
        ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === "server-only",
      );
    })
    .map((file) => path.relative(root, file).split(path.sep).join("/"))
    .sort();

  assert.deepEqual(missing, [...knownMissing].sort(), "remove baseline entries as files adopt server-only; new missing files fail");
});

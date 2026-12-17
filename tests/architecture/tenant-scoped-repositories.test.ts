import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = process.cwd();

function repositories(): string[] {
  return readdirSync(path.join(root, "src/modules"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const dir = path.join(root, "src/modules", entry.name, "infrastructure");
      try {
        return readdirSync(dir).filter((f) => f.endsWith(".repository.ts")).map((f) => path.join(dir, f));
      } catch {
        return [];
      }
    });
}

/** Exported repository functions that take a `companyId` but never use it: a query that forgot to scope itself. */
function unscoped(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body) continue;
    if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const takes = statement.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === "companyId");
    if (!takes) continue;
    let used = false;
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === "companyId") used = true;
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(statement.body, visit);
    if (!used) out.push(statement.name.text);
  }
  return out;
}

test("every repository function that takes a companyId uses it", () => {
  const files = repositories();
  assert.ok(files.length > 15, `expected the module repositories; found ${files.length}`);
  const offenders = files.flatMap((f) => unscoped(f).map((name) => `${path.relative(root, f)}: ${name}`));
  assert.deepEqual(offenders, []);
});

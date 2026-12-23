import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * ADR-0003: a use case refuses by returning `err`, never by throwing. The action pipeline and the API handler
 * treat a thrown `DomainError` as unexpected (the generic failure, a 500), so a use case that returns
 * `ServiceResult` but throws its refusal before reaching `attempt()` would show "Something went wrong" where a
 * calm message belongs. Every exported function in `src/modules/<m>/application/` that returns a `ServiceResult`
 * must therefore have a body of exactly
 *
 * - `return attempt(...)`, which turns anything thrown inside into an `err`; or
 * - one `try` whose `catch` returns `fromDomainError(...)`.
 */

const root = process.cwd();

function applicationFiles(): string[] {
  const modulesDir = path.join(root, "src/modules");
  return readdirSync(modulesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const dir = path.join(modulesDir, entry.name, "application");
      try {
        return readdirSync(dir, { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".ts"))
          .map((file) => path.join(dir, file));
      } catch {
        return [];
      }
    })
    .sort();
}

const isCallTo = (node: ts.Node | undefined, name: string): boolean =>
  !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;

/** Whether `body` turns every refusal into an `err` before it leaves the function. */
function refusesByReturning(body: ts.Block): boolean {
  const [only, ...rest] = body.statements;
  if (!only || rest.length > 0) return false;
  if (ts.isReturnStatement(only)) return isCallTo(only.expression, "attempt");
  if (ts.isTryStatement(only) && only.catchClause) {
    let returnsFromDomainError = false;
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && isCallTo(node.expression, "fromDomainError")) returnsFromDomainError = true;
      ts.forEachChild(node, visit);
    };
    visit(only.catchClause.block);
    return returnsFromDomainError;
  }
  return false;
}

/** `file: name` for each exported function returning `ServiceResult` whose body could throw a refusal. */
function offenders(files: string[]): { checked: number; offending: string[] } {
  let checked = 0;
  const offending: string[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) {
      if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body) continue;
      if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (!statement.type || !/\bServiceResult</.test(statement.type.getText(source))) continue;
      checked++;
      if (!refusesByReturning(statement.body)) offending.push(`${path.relative(root, file)}: ${statement.name.text}`);
    }
  }
  return { checked, offending };
}

test("every use case returning a ServiceResult refuses by returning err, never by throwing", () => {
  const { checked, offending } = offenders(applicationFiles());
  assert.ok(checked >= 60, `expected the migrated use cases, found ${checked}`);
  assert.deepEqual(offending, [], "wrap the body in attempt(), or catch and return fromDomainError()");
});

test("the check refuses a use case that throws before attempt()", () => {
  const sample = ts.createSourceFile(
    "x.ts",
    `export function bad(id: string): Promise<ServiceResult<string>> {
       if (!id) throw new DomainError("not_found");
       return attempt(async () => id);
     }
     export function good(id: string): Promise<ServiceResult<string>> {
       return attempt(async () => id);
     }`,
    ts.ScriptTarget.Latest,
    true,
  );
  const verdicts = sample.statements.filter(ts.isFunctionDeclaration).map((fn) => [fn.name?.text, refusesByReturning(fn.body as ts.Block)]);
  assert.deepEqual(verdicts, [
    ["bad", false],
    ["good", true],
  ]);
});

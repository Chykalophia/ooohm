import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import ts from "typescript";

const root = process.cwd();
const pipeline = /^(runFormAction|runStateAction|runActionThenGo|adminAction|adminRevealAction|adminActionThenGo|adminStateAction)$/;
const tokenActions: Record<string, RegExp> = {
  "src/app/approve/[token]/actions.ts": /formData\.get\(["']token["']\)[\s\S]*approveFromEmail/,
  "src/app/setup/actions.ts": /runFirstInstall\(serviceContext\(\),\s*parsed\.data,\s*env\.SETUP_TOKEN\)/,
};

function filesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(absolute) : absolute.endsWith(".ts") || absolute.endsWith(".tsx") ? [absolute] : [];
  });
}

const isDirective = (statement: ts.Statement): statement is ts.ExpressionStatement =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use server";

const isExported = (node: ts.Node) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

/** The only calls allowed after a bound pipeline result: they end the request, and start no other work. */
const afterPipeline = /^(redirect|permanentRedirect|notFound)$/;

function calleeName(call: ts.CallExpression): string {
  const callee = call.expression;
  return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
}

function isPipelineCall(node: ts.Expression | undefined): boolean {
  let expression = node;
  while (expression && (ts.isAwaitExpression(expression) || ts.isParenthesizedExpression(expression))) expression = expression.expression;
  return !!expression && ts.isCallExpression(expression) && pipeline.test(calleeName(expression));
}

/** Visits `node`'s descendants, but not into nested functions (their returns and awaits are their own). */
function walkOwnBody(node: ts.Node, visit: (child: ts.Node) => void): void {
  node.forEachChild((child) => {
    if (ts.isFunctionLike(child) || ts.isClassLike(child)) return;
    visit(child);
    walkOwnBody(child, visit);
  });
}

/** Whether an export declaration exports only types (`export type { T }` or `export { type T }`). */
function isTypeOnlyExport(statement: ts.ExportDeclaration): boolean {
  if (statement.isTypeOnly) return true;
  const clause = statement.exportClause;
  return !!clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((element) => element.isTypeOnly);
}

/** How many action-pipeline calls `node`'s own body makes (not counting nested functions). */
function countPipelineCalls(node: ts.Node): number {
  let count = isPipelineCall(node as ts.Expression) ? 1 : 0;
  walkOwnBody(node, (child) => {
    if (ts.isCallExpression(child) && isPipelineCall(child)) count++;
  });
  return count;
}

/**
 * Whether a pipeline call in `node` awaits anything in its own arguments (before the pipeline's auth check runs).
 * A synchronous call in the arguments (`runFormAction("a", pick(f), ...)`) is allowed: reading the form is the
 * common case, and without types a pure helper and a call that starts async work look the same. Review such calls.
 */
function awaitsIn(node: ts.Node): boolean {
  let found = false;
  walkOwnBody(node, (child) => {
    if (ts.isAwaitExpression(child) && !isPipelineCall(child.expression)) found = true;
  });
  return found;
}

/** A top-level `const x = await <pipeline call>(...)` statement in an action's body. */
function bindsPipelineResult(statement: ts.Statement): boolean {
  if (!ts.isVariableStatement(statement)) return false;
  const [only, ...rest] = statement.declarationList.declarations;
  return rest.length === 0 && !!only?.initializer && ts.isAwaitExpression(only.initializer) && isPipelineCall(only.initializer);
}

/**
 * Why an exported action's function is not guarded, or null when it is. Guarded means the
 * pipeline (and so its auth check) runs before anything else that is awaited, and nothing
 * leaves the action except through it: either every return returns the pipeline call and
 * the body ends with one, or the body binds `const x = await <pipeline>(...)` once and does
 * only synchronous work after it (shaping the state, or a redirect).
 */
function unguarded(fn: ts.SignatureDeclaration & { body?: ts.ConciseBody | undefined }): string | null {
  const body = fn.body;
  if (!body) return "has no body";
  const pipelineCalls = countPipelineCalls(body);
  if (pipelineCalls > 1) return "runs the action pipeline more than once";
  if (!ts.isBlock(body)) {
    if (!isPipelineCall(body)) return "does not return an action-pipeline call";
    return awaitsIn(body) ? "awaits work in the action pipeline's arguments" : null;
  }
  const last = body.statements.at(-1);
  const endsWithPipeline = !!last && ts.isReturnStatement(last) && isPipelineCall(last.expression);
  const bound = body.statements.findIndex(bindsPipelineResult);
  if (!endsWithPipeline && bound === -1) return "does not end by returning an action-pipeline call";

  let problem: string | null = null;
  body.statements.forEach((statement, index) => {
    const afterBinding = bound !== -1 && index > bound;
    const check = (node: ts.Node) => {
      if (problem) return;
      if (ts.isReturnStatement(node) && !afterBinding && !isPipelineCall(node.expression)) problem = "has a return that skips the action pipeline";
      else if (ts.isAwaitExpression(node) && !isPipelineCall(node.expression)) problem = afterBinding ? "awaits more work after the action pipeline" : "awaits work before the action pipeline";
      else if (ts.isAwaitExpression(node) && afterBinding) problem = "runs the action pipeline twice";
      else if (afterBinding && ts.isCallExpression(node) && !afterPipeline.test(calleeName(node))) problem = "calls more than a redirect after the action pipeline";
      else if (ts.isThrowStatement(node)) problem = "throws outside the action pipeline";
    };
    if (ts.isFunctionLike(statement) || ts.isClassLike(statement)) return;
    if (index === bound) {
      if (awaitsIn(statement)) problem ??= "awaits work in the action pipeline's arguments";
      return;
    }
    check(statement);
    walkOwnBody(statement, check);
  });
  return problem;
}

/** Every reason the server-action module at `relative` breaks the rule; empty when it is guarded. */
function checkActionModule(relative: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true, relative.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const fileLevel = sourceFile.statements.some(isDirective);
  const failures: string[] = [];

  // An inline "use server" (inside a function) makes a server action the scan below cannot see.
  const inline = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body as ts.Node) && (node.body as ts.Block).statements.some(isDirective)) {
      failures.push(`${relative}: inline "use server" function; move it into a "use server" module`);
    }
    node.forEachChild(inline);
  };
  sourceFile.forEachChild(inline);
  if (!fileLevel) return failures;

  // An export list hides what it exports from the scan below, so a "use server" module may not have one
  // (type-only lists export no action and are fine).
  const exportLists = sourceFile.statements.filter((statement) => ts.isExportDeclaration(statement) && !isTypeOnlyExport(statement));
  if (exportLists.length > 0) failures.push(`${relative}: an export list is not checked; export each action where it is declared`);

  const explicitTokenGuard = tokenActions[relative];
  if (explicitTokenGuard) {
    if (!explicitTokenGuard.test(source)) failures.push(`${relative}: token-guard allow-list no longer matches`);
    return failures;
  }

  let exportedCount = 0;
  for (const statement of sourceFile.statements) {
    if (!isExported(statement)) continue;
    if (ts.isFunctionDeclaration(statement)) {
      exportedCount++;
      const problem = unguarded(statement);
      if (problem) failures.push(`${relative}: ${statement.name?.text ?? "default export"} ${problem}`);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        exportedCount++;
        const name = ts.isIdentifier(declaration.name) ? declaration.name.text : declaration.name.getText(sourceFile);
        const init = declaration.initializer;
        const problem =
          init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
            ? unguarded(init)
            : isPipelineCall(init)
              ? null
              : "is not a function that returns an action-pipeline call";
        if (problem) failures.push(`${relative}: ${name} ${problem}`);
      }
    } else if (ts.isExportAssignment(statement)) {
      exportedCount++;
      failures.push(`${relative}: default export is not checked; export a named action`);
    }
  }
  if (exportedCount === 0 && exportLists.length === 0) failures.push(`${relative}: no exported server actions were checked`);
  return failures;
}

test("every exported server action returns the authenticated action pipeline's result, or has an explicit token guard", () => {
  const failures: string[] = [];
  let modules = 0;
  for (const file of filesBelow(path.join(root, "src"))) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("use server")) continue;
    modules++;
    failures.push(...checkActionModule(path.relative(root, file).split(path.sep).join("/"), source));
  }
  assert.ok(modules > 20, `found ${modules} server-action modules; the scan is looking in the wrong place`);
  assert.deepEqual(failures, []);
});

describe("the guard check itself", () => {
  const actionModule = (body: string) => `"use server";\nimport { runFormAction } from "x";\n${body}`;
  const check = (body: string, file = "src/app/thing/helpers.ts") => checkActionModule(file, actionModule(body));

  test("accepts an action that returns the pipeline call", () => {
    assert.deepEqual(check(`export async function a(_p: unknown, f: FormData) { const x = f.get("x"); return runFormAction("a", x, s, async () => "ok"); }`), []);
    assert.deepEqual(check(`export const a = async (_p: unknown, f: FormData) => runFormAction("a", f, s, async () => "ok");`), []);
  });

  test("scans a server-action module whatever its file name", () => {
    assert.match(check(`export async function a() { return { status: "ok" }; }`, "src/components/whatever.tsx").join(), /does not end by returning/);
  });

  test("refuses a pipeline call that is made but not returned", () => {
    assert.match(check(`export async function a(f: FormData) { await runFormAction("a", f, s, async () => "ok"); return { status: "ok" }; }`).join(), /does not end by returning/);
  });

  test("refuses an early return that skips the pipeline", () => {
    assert.match(
      check(`export async function a(f: FormData) { if (f.get("x")) return { status: "ok" }; return runFormAction("a", f, s, async () => "ok"); }`).join(),
      /return that skips/,
    );
  });

  test("refuses work awaited before the pipeline runs", () => {
    assert.match(check(`export async function a(f: FormData) { await deleteEverything(); return runFormAction("a", f, s, async () => "ok"); }`).join(), /awaits work before/);
  });

  test("refuses a pipeline call only in a branch or a nested function", () => {
    assert.match(check(`export async function a(f: FormData) { const go = () => runFormAction("a", f, s, async () => "ok"); return go(); }`).join(), /does not end by returning/);
  });

  test("accepts binding the pipeline's state, then only shaping it or redirecting", () => {
    assert.deepEqual(
      check(`export async function a(f: FormData) { const state = await runFormAction("a", f, s, async () => "ok"); if (state.status === "success") redirect("/x"); return state; }`),
      [],
    );
  });

  test("refuses more awaited work after a bound pipeline call", () => {
    assert.match(
      check(`export async function a(f: FormData) { const state = await runFormAction("a", f, s, async () => "ok"); await deleteEverything(); return state; }`).join(),
      /awaits more work after/,
    );
  });

  test("refuses work awaited in the pipeline call's arguments", () => {
    assert.match(check(`export const a = async (f: FormData) => runFormAction("a", await deleteEverything(), s, async () => "ok");`).join(), /arguments/);
    assert.match(
      check(`export async function a(f: FormData) { const state = await runFormAction("a", await deleteEverything(), s, async () => "ok"); return state; }`).join(),
      /arguments/,
    );
  });

  test("refuses running the pipeline twice", () => {
    assert.match(
      check(`export async function a(f: FormData) { const first = runFormAction("a", f, s, async () => "ok"); return runFormAction("b", f, s, async () => first); }`).join(),
      /more than once/,
    );
  });

  test("ignores a nested helper function's own returns", () => {
    assert.deepEqual(
      check(`export async function a(f: FormData) { function pick() { return f.get("x"); } return runFormAction("a", pick(), s, async () => "ok"); }`),
      [],
    );
  });

  test("refuses an export list, which the scan cannot follow, but not a type-only one", () => {
    assert.match(check(`async function a() { return { status: "ok" }; }\nexport { a };`).join(), /export list/);
    const guarded = `export const a = async (f: FormData) => runFormAction("a", f, s, async () => "ok");`;
    assert.deepEqual(check(`${guarded}\ntype T = string;\nexport type { T };`), []);
    assert.deepEqual(check(`${guarded}\ntype T = string;\nexport { type T };`), []);
  });

  test("refuses an export list even in a token-guarded module", () => {
    const source = `"use server";\nconst token = formData.get("token"); approveFromEmail(token);\nasync function unsafe() { await deleteEverything(); }\nexport { unsafe };`;
    assert.match(checkActionModule("src/app/approve/[token]/actions.ts", source).join(), /export list/);
  });

  test("refuses unawaited work started after a bound pipeline call", () => {
    const bound = `export async function a(f: FormData) { const state = await runFormAction("a", f, s, async () => "ok");`;
    assert.match(check(`${bound} void deleteEverything(); return state; }`).join(), /more than a redirect/);
    assert.match(check(`${bound} return deleteEverything(state); }`).join(), /more than a redirect/);
  });

  test("refuses an inline server action", () => {
    const source = `export function Page() { async function act() { "use server"; await deleteEverything(); } return null; }`;
    assert.match(checkActionModule("src/app/page.tsx", source).join(), /inline "use server"/);
  });
});

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = process.cwd();
const publicRoutes = new Set([
  "src/app/api/auth/[...all]/route.ts",
  "src/app/api/health/route.ts",
  "src/app/api/v1/openapi.json/route.ts",
  "src/app/favicon.svg/route.ts",
  "src/app/logo/[file]/route.ts",
]);
const trustedGuardModules: Record<string, Set<string>> = {
  apiGet: new Set(["@/app/api/v1/_lib/api-get"]),
  apiPost: new Set(["@/app/api/v1/_lib/api-get"]),
  currentUser: new Set(["@/lib/auth"]),
  requireUser: new Set(["@/lib/auth"]),
  handleCronTick: new Set(["./handler"]),
  handleFeedFetch: new Set(["./feed-fetch"]),
};

function routeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return routeFiles(absolute);
    return entry.name === "route.ts" ? [absolute] : [];
  });
}

function callsGuard(node: ts.Node, trustedNames: Set<string>): boolean {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    if (trustedNames.has(name)) return true;
  }
  return node.getChildren().some((child) => callsGuard(child, trustedNames));
}

function importedGuards(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const moduleName = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text;
      if (trustedGuardModules[importedName]?.has(moduleName)) names.add(element.name.text);
    }
  }
  return names;
}

test("every route handler authenticates or belongs to the explicit public-route list", () => {
  const failures: string[] = [];
  for (const file of routeFiles(path.join(root, "src/app"))) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (publicRoutes.has(relative)) continue;
    const source = readFileSync(file, "utf8");
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const trustedNames = importedGuards(sourceFile);
    const handlers = sourceFile.statements.filter((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && Boolean(statement.name && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(statement.name.text) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)),
    );
    const inlineHandlers = sourceFile.statements.flatMap((statement) => {
      if (!ts.isVariableStatement(statement) || !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return [];
      return statement.declarationList.declarations.filter((declaration) => ts.isIdentifier(declaration.name) && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(declaration.name.text));
    });
    if (handlers.length + inlineHandlers.length === 0) failures.push(`${relative}: no route handler was checked`);
    for (const handler of handlers) if (!handler.body || !callsGuard(handler.body, trustedNames)) failures.push(`${relative}: ${handler.name?.text} has no recognized guard`);
    for (const handler of inlineHandlers) if (!handler.initializer || !callsGuard(handler.initializer, trustedNames)) failures.push(`${relative}: handler has no recognized guard`);
  }
  assert.deepEqual(failures, []);
});

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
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

function hasPipelineCall(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    if (pipeline.test(name)) return true;
  }
  return node.getChildren().some(hasPipelineCall);
}

test("every exported server action uses the authenticated action pipeline or an explicit token guard", () => {
  const actionFiles = filesBelow(path.join(root, "src/app")).filter((file) => {
    if (!file.endsWith("actions.ts")) return false;
    const source = readFileSync(file, "utf8");
    return /^\s*["']use server["'];/m.test(source);
  });
  const failures: string[] = [];

  for (const file of actionFiles) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    const source = readFileSync(file, "utf8");
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const explicitTokenGuard = tokenActions[relative];
    if (explicitTokenGuard) {
      if (!explicitTokenGuard.test(source)) failures.push(`${relative}: token-guard allow-list no longer matches`);
      continue;
    }

    let exportedCount = 0;
    for (const statement of sourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        exportedCount++;
        if (!statement.body || !hasPipelineCall(statement.body)) failures.push(`${relative}: ${statement.name.text} has no action-pipeline call`);
      } else if (ts.isVariableStatement(statement) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          exportedCount++;
          if (!declaration.initializer || !hasPipelineCall(declaration.initializer)) failures.push(`${relative}: ${declaration.name.text} has no action-pipeline call`);
        }
      }
    }
    if (exportedCount === 0) failures.push(`${relative}: no exported server actions were checked`);
  }

  assert.deepEqual(failures, []);
});

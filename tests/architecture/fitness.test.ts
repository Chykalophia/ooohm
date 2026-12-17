import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const depcruise = path.join(root, "node_modules/.bin/depcruise");

test("dependency-cruiser scans the application and detects boundary violations and cycles in TS fixtures", () => {
  let sourceOutput = "";
  try {
    sourceOutput = execFileSync(depcruise, ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    sourceOutput = (error as { stdout?: string }).stdout ?? "";
  }
  const sourceReport = JSON.parse(sourceOutput) as { modules: unknown[] };
  assert.ok(sourceReport.modules.length > 300, `expected >300 scanned modules; found ${sourceReport.modules.length}`);

  const fixture = mkdtempSync(path.join(os.tmpdir(), "ooohm-architecture-"));
  try {
    mkdirSync(path.join(fixture, "src/domain"), { recursive: true });
    mkdirSync(path.join(fixture, "src/app"), { recursive: true });
    mkdirSync(path.join(fixture, "src/server/repositories"), { recursive: true });
    writeFileSync(path.join(fixture, "src/domain/bad.ts"), 'import "drizzle-orm";\nexport const bad = true;\n');
    writeFileSync(path.join(fixture, "src/app/bad.ts"), 'import "../server/repositories/bad";\nexport const page = true;\n');
    writeFileSync(path.join(fixture, "src/domain/loop-a.ts"), 'import "./loop-b";\n');
    writeFileSync(path.join(fixture, "src/domain/loop-b.ts"), 'import "./loop-a";\n');
    writeFileSync(path.join(fixture, "src/server/repositories/bad.ts"), "export const query = true;\n");
    writeFileSync(path.join(fixture, "cruiser.cjs"), `module.exports = {
      forbidden: [
        { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
        { name: "domain-is-pure", severity: "error", from: { path: "^src/domain/" }, to: { path: "drizzle-orm" } },
        { name: "app-not-to-repository", severity: "error", from: { path: "^src/app/" }, to: { path: "^src/server/repositories/" } }
      ],
      options: { doNotFollow: { path: "node_modules" } }
    };\n`);
    let output = "";
    try {
      output = execFileSync(depcruise, ["src", "--config", "cruiser.cjs", "--output-type", "json"], { cwd: fixture, encoding: "utf8" });
    } catch (error) {
      output = (error as { stdout?: string }).stdout ?? "";
    }
    const report = JSON.parse(output) as { summary: { violations: Array<{ rule: { name: string } }> } };
    const rules = new Set(report.summary.violations.map(({ rule }) => rule.name));
    assert.ok(rules.has("no-circular"));
    assert.ok(rules.has("domain-is-pure"));
    assert.ok(rules.has("app-not-to-repository"));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("the real config rejects deep imports into a module and wrong-way layer imports", () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), "ooohm-modules-"));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    writeFileSync(path.join(fixture, file), text);
  };
  try {
    write("tsconfig.json", "{}");
    write("src/modules/a/index.ts", 'export * from "./application/use";\n');
    write("src/modules/a/application/use.ts", 'import "../infrastructure/repo";\nexport const use = 1;\n');
    write("src/modules/a/infrastructure/repo.ts", 'import "../application/use";\nexport const repo = 1;\n');
    write("src/modules/a/ui/view.ts", 'import "../infrastructure/repo";\nexport const view = 1;\n');
    write("src/modules/a/domain/rule.ts", 'import "../infrastructure/repo";\nexport const rule = 1;\n');
    write("src/modules/b/application/other.ts", 'import "../../a/application/use";\nexport const other = 1;\n');
    write("src/app/page.ts", 'import "../modules/a/application/use";\nexport const page = 1;\n');
    writeFileSync(path.join(fixture, "cruiser.cjs"), `module.exports = require(${JSON.stringify(path.join(root, ".dependency-cruiser.cjs"))});\n`);
    let output = "";
    try {
      output = execFileSync(depcruise, ["src", "--config", "cruiser.cjs", "--output-type", "json"], { cwd: fixture, encoding: "utf8" });
    } catch (error) {
      output = (error as { stdout?: string }).stdout ?? "";
    }
    const report = JSON.parse(output) as { summary: { violations: Array<{ rule: { name: string } }> } };
    const rules = new Set(report.summary.violations.map(({ rule }) => rule.name));
    for (const name of ["no-deep-import-from-outside", "no-deep-import-across-modules", "module-layers-ui", "module-layers-infrastructure", "module-domain-is-pure"]) {
      assert.ok(rules.has(name), `${name} should fire; got ${[...rules].join(", ")}`);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

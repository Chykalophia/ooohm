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

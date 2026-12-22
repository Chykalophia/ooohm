import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * F11 (ADR-0009): a module's public entries never hand out a Drizzle row type or anything from `infrastructure/`.
 * Public entries are the files other code may import, as `.dependency-cruiser.cjs` defines them:
 * `src/modules/<m>/<name>.ts` (index.ts, read-model.ts, ports.ts, ...) and `src/modules/<m>/domain/index.ts`.
 *
 * An export offends when it
 * - is declared in a module's `infrastructure/` (a repository function, its types), reached directly or through any
 *   chain of `export *` / `export { x } from`;
 * - is declared in `src/db/schema.ts` (a table);
 * - is a type that is, or is built from, a row type; or
 * - is a function whose signature (parameters or return type) uses a row type.
 *
 * A row type is a type written with `$inferSelect` / `$inferInsert` (or Drizzle's `InferSelectModel` /
 * `InferInsertModel`), a type named `*Row` declared in `infrastructure/`, or a type built from one of those.
 *
 * Today's offenders are recorded in `.no-rows-exported-known.json`. The list only shrinks: a new offender fails, and so
 * does a listed one that no longer offends (remove it from the file).
 */

const root = process.cwd();
const baselineFile = ".no-rows-exported-known.json";

type Reason = "infrastructure" | "schema" | "row type" | "row type in signature";

function toPosix(file: string, base: string): string {
  return path.relative(base, file).split(path.sep).join("/");
}

/** The public entries of every module under `<base>/src/modules`. */
function publicEntries(base: string): string[] {
  const modulesDir = path.join(base, "src/modules");
  if (!existsSync(modulesDir)) return [];
  return readdirSync(modulesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const moduleDir = path.join(modulesDir, entry.name);
      const topLevel = readdirSync(moduleDir, { withFileTypes: true })
        .filter((file) => file.isFile() && /^[a-z-]+\.ts$/.test(file.name))
        .map((file) => path.join(moduleDir, file.name));
      const domainIndex = path.join(moduleDir, "domain/index.ts");
      return existsSync(domainIndex) ? [...topLevel, domainIndex] : topLevel;
    })
    .sort();
}

function createProgram(base: string, entries: string[]): ts.Program {
  const configPath = path.join(base, "tsconfig.json");
  const options: ts.CompilerOptions = existsSync(configPath)
    ? ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, base).options
    : { strict: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX };
  return ts.createProgram({ rootNames: entries, options: { ...options, noEmit: true, incremental: false } });
}

/** Lists every offending export of every public entry, as `<entry>: <name> (<reason>)`. */
function findRowExports(base: string): string[] {
  const entries = publicEntries(base);
  const program = createProgram(base, entries);
  const checker = program.getTypeChecker();
  const fileOf = (node: ts.Node) => toPosix(node.getSourceFile().fileName, base);
  const inInfrastructure = (node: ts.Node) => /^src\/modules\/[^/]+\/infrastructure\//.test(fileOf(node));
  const inSchema = (node: ts.Node) => fileOf(node) === "src/db/schema.ts";

  const resolve = (symbol: ts.Symbol): ts.Symbol => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);

  const rowDeclarations = new Map<ts.Node, boolean>();
  /** True for a row type: written with Drizzle's inference, named `*Row` in infrastructure, or built from one. */
  function isRowDeclaration(declaration: ts.Node): boolean {
    const known = rowDeclarations.get(declaration);
    if (known !== undefined) return known;
    rowDeclarations.set(declaration, false); // a recursive type is not a row through itself
    let row = false;
    if (ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)) {
      row = (inInfrastructure(declaration) && declaration.name.text.endsWith("Row")) || typeNodeUsesRow(declaration);
    }
    rowDeclarations.set(declaration, row);
    return row;
  }

  /** True when a type node (or a declaration's type, heritage and parameters) mentions a row type. */
  function typeNodeUsesRow(node: ts.Node): boolean {
    let found = false;
    const visit = (child: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(child) && (child.text === "$inferSelect" || child.text === "$inferInsert")) {
        found = true;
        return;
      }
      if (ts.isTypeReferenceNode(child) || ts.isExpressionWithTypeArguments(child)) {
        const name = ts.isTypeReferenceNode(child) ? child.typeName : child.expression;
        const text = ts.isIdentifier(name) ? name.text : ts.isQualifiedName(name) ? name.right.text : "";
        if (text === "InferSelectModel" || text === "InferInsertModel") {
          found = true;
          return;
        }
        const symbol = checker.getSymbolAtLocation(ts.isQualifiedName(name) ? name.right : name);
        if (symbol && (resolve(symbol).declarations ?? []).some(isRowDeclaration)) {
          found = true;
          return;
        }
      }
      // Function and method bodies are not part of the type.
      if (ts.isBlock(child)) return;
      ts.forEachChild(child, visit);
    };
    visit(node);
    return found;
  }

  /** The object types of every row declaration in the program, to recognise a row in an inferred type. */
  const rowTypes = new Set<ts.Type>();
  for (const sourceFile of program.getSourceFiles()) {
    if (!toPosix(sourceFile.fileName, base).startsWith("src/")) continue;
    for (const statement of sourceFile.statements) {
      if ((ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && isRowDeclaration(statement)) {
        const type = checker.getTypeAtLocation(statement.name);
        if (type.flags & ts.TypeFlags.Object) rowTypes.add(type);
      }
    }
  }

  /** True when an inferred type is or contains a row type (type arguments, unions and intersections included). */
  function typeUsesRow(type: ts.Type, seen = new Set<ts.Type>()): boolean {
    if (seen.has(type)) return false;
    seen.add(type);
    if (rowTypes.has(type)) return true;
    const named = [type.aliasSymbol, type.getSymbol()].filter((symbol): symbol is ts.Symbol => symbol !== undefined);
    if (named.some((symbol) => symbol.name === "InferSelectModel" || symbol.name === "InferInsertModel")) return true;
    if (named.some((symbol) => (symbol.declarations ?? []).some(isRowDeclaration))) return true;
    const parts = [
      ...(type.aliasTypeArguments ?? []),
      ...(type.isUnionOrIntersection() ? type.types : []),
      ...((type.flags & ts.TypeFlags.Object) !== 0 && ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
        ? checker.getTypeArguments(type as ts.TypeReference)
        : []),
    ];
    return parts.some((part) => typeUsesRow(part, seen));
  }

  function signatureUsesRow(declaration: ts.Declaration): boolean {
    const functionLike =
      ts.isFunctionDeclaration(declaration) ? declaration
      : ts.isVariableDeclaration(declaration) && declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
        ? declaration.initializer
        : undefined;
    if (!functionLike) return false;
    const typeParts = [...(functionLike.typeParameters ?? []), ...functionLike.parameters, ...(functionLike.type ? [functionLike.type] : [])];
    if (typeParts.some(typeNodeUsesRow)) return true;
    const signature = checker.getSignatureFromDeclaration(functionLike);
    return signature !== undefined && typeUsesRow(checker.getReturnTypeOfSignature(signature));
  }

  function reasonFor(symbol: ts.Symbol): Reason | undefined {
    const declarations = resolve(symbol).declarations ?? [];
    if (declarations.some(inInfrastructure)) return "infrastructure";
    if (declarations.some(inSchema)) return "schema";
    if (declarations.some(isRowDeclaration)) return "row type";
    if (declarations.some(signatureUsesRow)) return "row type in signature";
    return undefined;
  }

  return entries.flatMap((entry) => {
    const sourceFile = program.getSourceFile(entry);
    const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile);
    if (!moduleSymbol) return [];
    return checker.getExportsOfModule(moduleSymbol).flatMap((symbol) => {
      const reason = reasonFor(symbol);
      return reason ? [`${toPosix(entry, base)}: ${symbol.name} (${reason})`] : [];
    });
  }).sort();
}

test("module public entries export no row types and nothing from infrastructure, beyond the recorded baseline", () => {
  const baseline = JSON.parse(readFileSync(path.join(root, baselineFile), "utf8")) as string[];
  const found = findRowExports(root);
  const known = new Set(baseline);
  const current = new Set(found);
  const added = found.filter((offender) => !known.has(offender));
  const fixed = baseline.filter((offender) => !current.has(offender));
  assert.deepEqual(
    { added, fixed },
    { added: [], fixed: [] },
    [
      added.length ? `New exports of rows or infrastructure (return a DTO from the application layer instead):\n  ${added.join("\n  ")}` : "",
      fixed.length ? `No longer offending; remove these from ${baselineFile}:\n  ${fixed.join("\n  ")}` : "",
    ].filter(Boolean).join("\n"),
  );
  assert.deepEqual(baseline, [...baseline].sort(), `keep ${baselineFile} sorted`);
});

test("the check finds row types and infrastructure exports through re-export chains", () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), "ooohm-rows-"));
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    writeFileSync(path.join(fixture, file), content);
  };
  try {
    write("src/db/schema.ts", "export const things = { $inferSelect: { id: '' }, $inferInsert: { id: '' } };\n");
    write(
      "src/modules/m/infrastructure/repo.ts",
      [
        'import { things } from "../../../db/schema";',
        "export type ThingRow = typeof things.$inferSelect;",
        "export type HandRow = { id: string };",
        "export function findThing(): ThingRow { return { id: '' }; }",
      ].join("\n"),
    );
    write(
      "src/modules/m/application/use-case.ts",
      [
        'import { findThing, type HandRow, type ThingRow } from "../infrastructure/repo";',
        "export type ThingDto = { id: string };",
        "export type Wrapped = ThingRow & { extra: boolean };",
        "export type Inferred = typeof import('../../../db/schema').things.$inferInsert;",
        "export function leaks(): Promise<HandRow[]> { return Promise.resolve([]); }",
        "export function leaksInferred() { return [findThing()]; }",
        "export const arrow = (): ThingRow => findThing();",
        "export function takesRow(row: ThingRow): ThingDto { return { id: row.id }; }",
        "export function clean(): ThingDto { return { id: findThing().id }; }",
      ].join("\n"),
    );
    write("src/modules/m/application/chain.ts", 'export * from "./use-case";\n');
    write("src/modules/m/index.ts", 'export * from "./application/chain";\nexport { things } from "../../db/schema";\n');
    write("src/modules/m/read-model.ts", 'export { findThing as find } from "./infrastructure/repo";\n');
    write("src/modules/m/domain/index.ts", "export type Pure = { id: string };\n");

    assert.deepEqual(findRowExports(fixture), [
      "src/modules/m/index.ts: Inferred (row type)",
      "src/modules/m/index.ts: Wrapped (row type)",
      "src/modules/m/index.ts: arrow (row type in signature)",
      "src/modules/m/index.ts: leaks (row type in signature)",
      "src/modules/m/index.ts: leaksInferred (row type in signature)",
      "src/modules/m/index.ts: takesRow (row type in signature)",
      "src/modules/m/index.ts: things (schema)",
      "src/modules/m/read-model.ts: find (infrastructure)",
    ]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

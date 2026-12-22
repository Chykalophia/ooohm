import assert from "node:assert/strict";
import { test } from "node:test";
import { type DescriptionRow, formatSchemaDescription, maskConnectionStrings } from "../../scripts/schema-description.mts";

// Fitness F15 (ADR-0011): the live drift check compares two descriptions as text, so the same
// schema must always print the same way, whatever order the catalog returned its rows in.

const rows: DescriptionRow[] = [
  { object: "table public.leave_types", section: "2 constraint", ord: 0, line: "constraint leave_types_pkey PRIMARY KEY (id)" },
  { object: "table public.companies", section: "1 column", ord: 2, line: "column name text not null" },
  { object: "table public.companies", section: "1 column", ord: 1, line: "column id uuid not null default gen_random_uuid()" },
  { object: "schema public", section: "0 schema", ord: 0, line: "" },
  { object: "table public.companies", section: "3 index", ord: 0, line: "CREATE UNIQUE INDEX companies_pkey ON public.companies USING btree (id)" },
  { object: "table public.companies", section: "2 constraint", ord: 0, line: "constraint companies_pkey PRIMARY KEY (id)" },
  { object: "function public.f()", section: "0 definition", ord: 0, line: "CREATE FUNCTION public.f()\n RETURNS integer\n\nAS $$ select 1 $$  \n" },
];

const expected = [
  "function public.f()",
  "  CREATE FUNCTION public.f()",
  "     RETURNS integer",
  "",
  "    AS $$ select 1 $$",
  "schema public",
  "table public.companies",
  "  column id uuid not null default gen_random_uuid()",
  "  column name text not null",
  "  constraint companies_pkey PRIMARY KEY (id)",
  "  CREATE UNIQUE INDEX companies_pkey ON public.companies USING btree (id)",
  "table public.leave_types",
  "  constraint leave_types_pkey PRIMARY KEY (id)",
  "",
].join("\n");

test("prints objects in name order, each with its lines by section, then position, then text", () => {
  assert.equal(formatSchemaDescription(rows), expected);
});

test("prints the same text whatever order the rows arrive in", () => {
  assert.equal(formatSchemaDescription([...rows].reverse()), expected);
  const shuffled = [rows[3], rows[0], rows[5], rows[1], rows[6], rows[4], rows[2]].filter((r) => r !== undefined);
  assert.equal(formatSchemaDescription(shuffled), expected);
});

test("keeps column order, which is part of a table's shape, rather than sorting columns by name", () => {
  const text = formatSchemaDescription([
    { object: "table public.t", section: "1 column", ord: 1, line: "column zeta text" },
    { object: "table public.t", section: "1 column", ord: 2, line: "column alpha text" },
  ]);
  assert.equal(text, "table public.t\n  column zeta text\n  column alpha text\n");
});

test("sorts by code point, so the output does not depend on the machine's locale", () => {
  const text = formatSchemaDescription([
    { object: "table public.b", section: "0 relation", ord: 0, line: "" },
    { object: "table public.B", section: "0 relation", ord: 0, line: "" },
    { object: "table public._a", section: "0 relation", ord: 0, line: "" },
  ]);
  assert.equal(text, "table public.B\ntable public._a\ntable public.b\n");
});

test("a column added by hand changes the text", () => {
  const withColumn = [...rows, { object: "table public.companies", section: "1 column", ord: 3, line: "column hand_added text" }];
  assert.notEqual(formatSchemaDescription(withColumn), expected);
  assert.match(formatSchemaDescription(withColumn), /^ {2}column hand_added text$/m);
});

test("an empty schema prints as nothing", () => {
  assert.equal(formatSchemaDescription([]), "");
});

test("masks connection strings and the password they carry, wherever they appear in a message", () => {
  const url = "postgresql://ooohm_schema_read:s3cret-Pa55@ep-x.neon.tech/neondb?sslmode=require";
  const masked = maskConnectionStrings(`connect failed for ${url} (password s3cret-Pa55 rejected)`, url);
  assert.equal(masked, "connect failed for postgres://*** (password *** rejected)");
  assert.equal(maskConnectionStrings("postgres://u:p@h/db and postgres://other@h2/x", undefined), "postgres://*** and postgres://***");
  assert.equal(maskConnectionStrings("nothing to hide", url), "nothing to hide");
});

test("masks a percent-encoded password in its decoded form too", () => {
  const url = "postgres://reader:a%2Fb%40c@host/db";
  assert.equal(maskConnectionStrings("password a/b@c and a%2Fb%40c", url), "password *** and ***");
});

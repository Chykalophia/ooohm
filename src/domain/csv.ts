/**
 * CSV (RFC 4180): writing downloads that open in a spreadsheet, and reading uploads. Pure.
 */

import { DomainError } from "./errors";

export type CsvCell = string | number | boolean | null | undefined;

/**
 * Characters that make a spreadsheet read a cell as a formula. A cell starting with one,
 * after any spaces or quotes, gets a leading `'`, so text a person typed (a leave note) can
 * never run as a formula when an admin opens the file (CSV injection).
 */
const FORMULA_START = /^[ "]*[=+\-@\t\r]/;

/**
 * A formula character right after something a spreadsheet may split a cell on: a comma,
 * semicolon or tab (the list separator differs by locale) or a line break, with any spaces or
 * quotes between (a reader that splits mid-row can read `""=1` as `=1`). Quoting alone does
 * not cover this: a spreadsheet whose separator is `;` reads our `,`-separated row as one field per `;`, so the quote opening a cell mid-row is just
 * a character there, and `Ann,"x;=1+1;",3` still yields the field `=1+1`. So the formula
 * character gets a `'` too, and no split, in any locale, starts a field with a formula.
 */
const FORMULA_AFTER_SEPARATOR = /([,;\t\r\n][ "]*)([=+\-@])/g;

/** Characters that make a cell quoted: a quote, any locale's list separator, or a line break. */
const NEEDS_QUOTES = /[",;\t\r\n]/;

/**
 * One cell: quoted when it holds a quote, comma, semicolon, tab or line break; formula-looking
 * text neutralized at its start and after each separator or line break.
 */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  const text = (FORMULA_START.test(value) ? `'${value}` : value).replace(FORMULA_AFTER_SEPARATOR, "$1'$2");
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A whole CSV document: a header row, then each row, lines ending in CRLF. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * Only spaces may sit between a closing quote and the next delimiter; anything else means
 * the file is not the CSV it looks like, so refuse it rather than guess. Returns the index
 * of the delimiter (or the end of the text).
 */
function skipAfterClosingQuote(source: string, from: number): number {
  let i = from;
  while (source[i] === " " || source[i] === "\t") i++;
  if (i < source.length && source[i] !== "," && source[i] !== "\r" && source[i] !== "\n") {
    throw new DomainError("invalid_input", "A quoted cell in the file has text after its closing quote.");
  }
  return i;
}

/** One step inside a quoted cell at `i`: the text it adds, where to go next, and whether the cell closed. */
function quotedStep(source: string, i: number): { text: string; next: number; closed: boolean } {
  if (source[i] !== '"') return { text: source[i] ?? "", next: i + 1, closed: false };
  if (source[i + 1] === '"') return { text: '"', next: i + 2, closed: false };
  return { text: "", next: skipAfterClosingQuote(source, i + 1), closed: true };
}

/**
 * Reads a CSV document (RFC 4180, as spreadsheets save it) into rows of cells. Cells are
 * returned as written, untrimmed. Lines may end in CRLF, LF or a lone CR; a leading byte
 * order mark and one trailing line break are dropped.
 *
 * @throws DomainError `invalid_input` when a quoted cell is never closed or has text after
 *   its closing quote, or a quote appears in the middle of an unquoted cell.
 */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith("﻿") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  // Whether the current cell was opened by a quote, so `""` alone still counts as a cell.
  let wasQuoted = false;
  let i = 0;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
    wasQuoted = false;
  };
  while (i < source.length) {
    const ch = source[i];
    if (quoted) {
      const step = quotedStep(source, i);
      cell += step.text;
      quoted = !step.closed;
      i = step.next;
      continue;
    }
    if (ch === '"') {
      // A quote opens a cell (spaces before it are dropped); anywhere else the file is
      // not the CSV it looks like (`Ann "A, B"` would split at the comma), so refuse it.
      if (cell.trim() !== "") throw new DomainError("invalid_input", "A cell in the file has a quote in the middle. Put the whole cell in quotes.");
      cell = "";
      quoted = true;
      wasQuoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      wasQuoted = false;
    } else if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && source[i + 1] === "\n") i++;
    } else cell += ch;
    i++;
  }
  if (quoted) throw new DomainError("invalid_input", "A quoted cell in the file is never closed.");
  if (cell !== "" || wasQuoted || row.length > 0) endRow();
  return rows;
}

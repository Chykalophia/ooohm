import assert from "node:assert/strict";

/**
 * The first element of `rows`, failing the test when there is none. Use it where a test
 * reads a row it expects to exist (`const row = firstRow(await db.select()...)`), so strict
 * index checks get an asserted value rather than a bare `!`.
 */
export function firstRow<T>(rows: readonly T[], what = "row"): T {
  const row = rows[0];
  assert.ok(row !== undefined, `expected a ${what}, found none`);
  return row;
}

/** The element at `index`, failing the test when the list is shorter. */
export function at<T>(rows: readonly T[], index: number, what = "item"): T {
  const row = rows[index];
  assert.ok(
    row !== undefined,
    `expected ${what} ${index}, the list has ${rows.length}`,
  );
  return row;
}

type Tuple<T, N extends number, R extends T[] = []> = R["length"] extends N ? R : Tuple<T, N, [T, ...R]>;

/**
 * The first `n` elements of `rows` as a tuple, failing the test when there are fewer:
 * `const [a, b] = take(await seed(), 2)`.
 */
export function take<T, N extends number>(rows: readonly T[], n: N): Tuple<T, N> {
  assert.ok(rows.length >= n, `expected at least ${n} items, found ${rows.length}`);
  return rows.slice(0, n) as Tuple<T, N>;
}

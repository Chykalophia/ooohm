import "server-only";
import * as React from "react";

/**
 * Marks `value` so React refuses to pass that very object to a Client Component, naming
 * `message` in the error (React's `experimental_taintObjectReference`). Applied to rows
 * loaded for the signed-in person, which hold more than any screen shows (email, role,
 * company). Pass the fields a component needs, never the object.
 *
 * Tainting follows the reference only: a copy is untainted, which is why pages copy out
 * fields. Needs `experimental.taint` in `next.config.ts`, which also puts the app on
 * React's experimental channel. Where the API is absent (unit tests run plain React) this
 * does nothing.
 */
export function taintObject<T extends object>(message: string, value: T): T {
  const taint = (React as unknown as { experimental_taintObjectReference?: (message: string, object: object) => void })
    .experimental_taintObjectReference;
  if (typeof taint === "function") taint(message, value);
  return value;
}

import "server-only";
/** What the holidays use cases hand to other code: plain values, never a table row (ADR-0009). */

/** One company holiday: a single day. */
export interface HolidayDto {
  id: string;
  date: string;
  name: string;
}

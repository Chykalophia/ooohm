# holidays (Tier 2)

Public API: `@/modules/holidays` (use cases), plus any leaf entry files beside `index.ts` (`read-model.ts`, `recording.ts`, `adapter.ts`, …) and `@/modules/holidays/domain` (pure rules). Layers: `domain/`, `application/`, `infrastructure/`. Moved here from the old `src/server/services`, `src/server/repositories` and `src/domain` in A6; behaviour unchanged.

**Results (ADR-0003).** The admin commands (`addHoliday`, `addHolidayRange`, `addUsFederalHolidays`, `renameHoliday(s)`,
`deleteHoliday(s)`) return a `ServiceResult`. Inside the unit of work a refusal is still thrown, so the transaction
rolls back; `attempt()` (`@/shared/lib/result`) turns it into an `err` once the transaction has settled.
`listHolidaysForAdmin` (read by the page) still throws.

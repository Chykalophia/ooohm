# organisation (Tier 2)

Company structure. Levels only so far (departments follow in A6).

**Public API (`index.ts`):** `createLevel`, `renameLevel`, `deleteLevel`, `listLevelsForAdmin` (admin use cases),
`findLevel`, `listLevels` (read lookups for people, allowance rules and the audit log).

**Results (ADR-0003).** The admin commands (company settings, appearance and logo; create, rename and delete departments
and levels, a department's manager and limit; create, edit, archive and reorder leave types) return a `ServiceResult`.
Inside the unit of work a refusal is still thrown, so the transaction rolls back; `attempt()` (`@/shared/lib/result`)
turns it into an `err` once the transaction has settled. The reads the admin pages call (`getCompanySettings`,
`list*ForAdmin`, `getLeaveTypeForAdmin`, appearance and logo lookups) still throw.

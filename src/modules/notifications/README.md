# notifications (Tier 2)

Public API: `@/modules/notifications` (use cases), plus any leaf entry files beside `index.ts` (`read-model.ts`, `recording.ts`, `adapter.ts`, …) and `@/modules/notifications/domain` (pure rules). Layers: `domain/`, `application/`, `infrastructure/`. Moved here from the old `src/server/services`, `src/server/repositories` and `src/domain` in A6; behaviour unchanged.

**Results (ADR-0003).** `saveEmailCopy`, `resetEmailCopy` and `previewEmail` return a `ServiceResult`; inside the unit of
work (`inTransaction`, `commitThenNotify`) a refusal is still thrown so the transaction rolls back, and `attempt()`
(`@/shared/lib/result`) turns it into an `err` once it has settled. The reads the admin pages call (`listEmailsForAdmin`,
`getEmailForAdmin`) still throw.

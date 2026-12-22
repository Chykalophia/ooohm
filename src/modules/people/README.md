# people (Tier 2)

Public API: `@/modules/people` (use cases), plus any leaf entry files beside `index.ts` (`read-model.ts`, `recording.ts`, `adapter.ts`, …) and `@/modules/people/domain` (pure rules). Layers: `domain/`, `application/`, `infrastructure/`. Moved here from the old `src/server/services`, `src/server/repositories` and `src/domain` in A6; behaviour unchanged.

**Results (ADR-0003).** The commands the server actions call return a `ServiceResult`: `invitePerson`, `resendInvite`,
`updatePerson`, `deactivatePerson`, `reactivatePerson`, `deletePerson`, `cancelScheduledDeletion`, `previewPeopleImport`,
`importPeople`, `exportPersonRecords` (the records download), `setColorMode` and `renameSelf`. Inside the unit of work a
refusal is still thrown, so the transaction rolls back; `attempt()` (`@/shared/lib/result`) turns it into an `err` once
the transaction has settled. A `deletion_blocked` err carries its blockers as `details` (`deletionBlockersOf`).

**Not yet:** the queries the pages call (`listPeople`, `getPersonDetail`, `getPersonFormOptions`, `getDeletionPreview`,
`getAccount`, `hasPasskey`, `getTeamMember`) still throw, and the daily job's `runDueScrubs` keeps its own error handling.

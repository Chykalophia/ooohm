# leave (Tier 3)

**Public API:** `@/modules/leave` (use cases: submit, cancel, on-behalf, recount, dashboard and request queries),
`@/modules/leave/domain` (the pure rules: request shape and status machine, day counting, overlap, coverage), and
`@/modules/leave/read-model` (repository reads that approvals, balances and the admin services still call; A4/A5 replace
them with ports).

Layers: `domain/`, `application/` (use cases), `infrastructure/drizzle-leave-request.repository.ts`.

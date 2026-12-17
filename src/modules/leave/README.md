# leave (Tier 3)

**Public API:** `@/modules/leave` (use cases: submit, cancel, on-behalf, recount, dashboard and request queries),
`@/modules/leave/domain` (the pure rules: request shape and status machine, day counting, overlap, coverage), and
`@/modules/leave/read-model` (repository reads that approvals, balances and the admin services still call; A4/A5 replace
them with ports).

Layers: `domain/`, `application/` (use cases), `infrastructure/drizzle-leave-request.repository.ts`.

## Domain model (A3)

- `domain/`: the pure rules the use cases call (`assertValidRange`, `rangesOverlap`, `assertCancellableOn`, the status
  machine, day counting, coverage). They throw a `DomainError`, so a refusal inside a unit of work rolls it back.
- `ports.ts` (a leaf entry, so infrastructure and application can both import it): `StoredLeaveRequest`, the plain value
  the use cases work on (a table row never leaves infrastructure), and `RoutingRequester`, the requester as approval
  routing needs them.

**Results (ADR-0003).** `submitLeaveRequest`, `cancelLeaveRequest`, `addLeaveFor` and `removeLeaveFor` (and approvals'
`decideLeaveRequest`) return a `ServiceResult`. Inside the unit of work a refusal is still thrown, so the transaction
rolls back; `attempt()` (`@/shared/lib/result`) turns it into an `err` once the transaction has settled. The server
actions pass the result straight to the pipeline; tests that want the value use `tests/support/unwrapped.ts`.

**On ports.** `application/cancel-leave-request.ts` is the pattern: `cancelLeaveCore` asks its world one question per
method (`CancelLeavePorts`) and holds the rules, so `tests/unit/modules/leave/use-cases/cancel-leave-request.test.ts`
runs it on `tests/support/cancel-world.ts`; `cancelLeaveRequest` supplies the Drizzle ports inside one transaction. There
is no general unit-of-work port: each use case names the few questions it asks.

Removing leave on behalf (`application/remove-leave-for.ts`, `tests/support/remove-world.ts`) and approvals' decision
(`decide-leave-request.ts`) follow the same pattern.

Submit (`submit-leave-request.ts`), add on behalf (`add-leave-for.ts`) and recount (`recount-leave-core.ts`) follow it
too, each run on a fake world in `tests/support/`; `previewLeaveFor` reuses add-for's access and balance-hiding rules.
The fake worlds keep requests in `tests/support/in-memory-leave-requests.ts`.

**Not yet:** the queries (`getDashboard`, `listMyRequests`, `getMyRequest`, `previewLeaveFor`) still throw rather than
return a `ServiceResult`, and read other modules' read models directly.

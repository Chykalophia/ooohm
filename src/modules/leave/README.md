# leave (Tier 3)

**Public API:** `@/modules/leave` (use cases: submit, cancel, on-behalf, recount, dashboard and request queries),
`@/modules/leave/domain` (the pure rules: request shape and status machine, day counting, overlap, coverage), and
`@/modules/leave/read-model` (repository reads that approvals, balances and the admin services still call; A4/A5 replace
them with ports).

Layers: `domain/`, `application/` (use cases), `infrastructure/drizzle-leave-request.repository.ts`.

## Domain model (A3)

- `domain/date-range.ts`, `day-count.ts`: `DateRange` and `DayCount` values, built through functions that return a
  `ServiceResult` (an error value, never a throw).
- `domain/leave-request-aggregate.ts`: `submitRequest`, `cancelRequest`, `decideRequest`: pure functions over a
  readonly `LeaveRequest` that return the new request and the events the change records. No database or clock: the
  company's `today` and the requester's other active requests are passed in. They wrap the existing rules
  (`assertValidRange`, `rangesOverlap`, `assertCancellableOn`), which keep their throwing form for the use cases that
  call them today.
- `ports.ts` (a leaf entry, so infrastructure and application can both import it): `LeaveRequestRepository`, with `infrastructure/drizzle-leave-request-store.ts` as the
  Drizzle implementation and `tests/support/in-memory-leave-request-repository.ts` as the fake. Both run the same
  contract, `tests/support/leave-request-repository.contract.ts`.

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

**Not yet:** recount is not split this way (submit and adding leave on behalf now are: `application/submit-leave-request.ts`, `application/add-leave-for.ts`, with `tests/support/submit-world.ts` and `tests/support/on-behalf-world.ts`; `previewLeaveFor` reuses add-for's access and balance-hiding rules); the queries (`getDashboard`, `listMyRequests`, `getMyRequest`, `previewLeaveFor`, `recountLeave`) still
throw. The use cases take a Drizzle transaction and call other modules' read models directly, so they do not yet run on
`InMemoryLeaveRequestRepository`, and they do not call the aggregate or the router: that needs a unit-of-work port and
ports for those reads.

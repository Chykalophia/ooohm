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

**Not yet:** the use cases (`submitLeaveRequest` and the rest) still throw `DomainError` and take `ctx`; they do not
yet call the aggregate or the port, and do not return `ServiceResult`. Changing their return type changes exported
signatures that actions and the REST API depend on, so it is a separate, owner-approved change.

# approvals (Tier 3)

Who approves a request, and the decision.

**Public API:** `@/modules/approvals` (decide, inbox, routing: `loadApprovalContext` stays the one routing loader, reroute on
change, email-approval links) and `@/modules/approvals/domain` (`approvalRuleFor`, approval modes).
Leave calls approvals; approvals reads leave only through `@/modules/leave/read-model` (until a port replaces it), so the
dependency points one way.

## Ports (A4)

- `ports.ts`: `ApprovalContextReader`, with `application/approval-context-reader.ts` wrapping `loadApprovalContext` (still
  the one routing loader) and `tests/support/approval-world.ts` as the in-memory reader. Both pass
  `tests/support/approval-context-reader.contract.ts`.
- `currentApprover` answers "who should hold this pending request now?" for re-routing after an admin change.
- Submit routes through its own port: `approvalRuleFor(mode).resolve(await loadApprovalContext(...))`.
  `tests/unit/modules/approval-router.test.ts` runs the same rules on the in-memory reader.

`decideLeaveRequest` returns a `ServiceResult` (see the leave README).

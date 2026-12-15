# approvals (Tier 3)

Who approves a request, and the decision.

**Public API:** `@/modules/approvals` (decide, inbox, routing: `loadApprovalContext` stays the one routing loader, reroute on
change, email-approval links) and `@/modules/approvals/domain` (`approvalRuleFor`, approval modes).
Leave calls approvals; approvals reads leave only through `@/modules/leave/read-model` (until a port replaces it), so the
dependency points one way.

## Ports (A4)

- `@/modules/leave/ports` owns `ApprovalRouter` (who decides this request?); `router.ts` here implements it over an
  `ApprovalContextReader` and the company's `ApprovalRule`, so approvals depends on leave and not the other way round.
- `ports.ts`: `ApprovalContextReader`, with `application/approval-context-reader.ts` wrapping `loadApprovalContext` (still
  the one routing loader) and `tests/support/approval-world.ts` as the in-memory reader. Both pass
  `tests/support/approval-context-reader.contract.ts`.
- `currentApprover` answers "who should hold this pending request now?" for re-routing after an admin change.

**Not yet:** `submitLeaveRequest` still builds its context with `loadApprovalContext` directly rather than calling the
router, and the decide use case does not yet return `ServiceResult` (exported signatures; see the leave README).

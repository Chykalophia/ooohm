# approvals (Tier 3)

Who approves a request, and the decision.

**Public API:** `@/modules/approvals` (decide, inbox, routing: `loadApprovalContext` stays the one routing loader, reroute on
change, email-approval links) and `@/modules/approvals/domain` (`approvalRuleFor`, approval modes).
Leave calls approvals; approvals reads leave only through `@/modules/leave/read-model` (until a port replaces it), so the
dependency points one way.

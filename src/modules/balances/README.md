# balances (Tier 3)

Allowances, balances, allowance rules and the yearly rollover.

**Public API:** `@/modules/balances` (`loadAllowanceDefaults` is still the one default-reading path, `loadBalances`, rollover,
admin allowance and rule use cases), `@/modules/balances/domain` (allowance policy, allowance rules, leave type settings),
`@/modules/balances/read-model` (repository reads other modules still use directly).

## Policy, rollover plan and store (A5)

- The `AllowancePolicy` strategy and its registry were already here: `resolveAllowancePolicy(key)` and
  `ALLOWANCE_POLICY_KEYS` in `domain/allowance-policy.ts` (an unknown key throws `policy_unavailable`; nothing falls back),
  tested in `tests/unit/allowance-policy.test.ts`.
- `domain/rollover-plan.ts`: `planTypeRollover` is the rollover's decision for one person and type (nothing, set the
  carry, or create next year's row). `application/rollover.ts` calls it and performs the write, so the rule has one
  home; `tests/unit/modules/rollover-plan.test.ts` shows on an in-memory store that carryover is off by default, capped
  by `carryoverMaxDays`, and that a second run writes nothing.
- `ports.ts`: `AllowanceStore`, with `infrastructure/drizzle-allowance-store.ts` and the in-memory fake in
  `tests/support`, both passing `tests/support/allowance-store.contract.ts`.

**Not yet:** `rollMember` and the admin edits still call the repository functions directly rather than the store, and
`roll-over-year.ts` is not split out as its own use case file (`rollMember`/`rollType` are split by function since the
size-limit burn-down).

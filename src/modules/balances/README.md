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

- `application/roll-over-year.ts`: `rollType`, one leave type for one person, written against `AllowanceStore` and a
  `record` callback, so `tests/unit/modules/roll-over-year.test.ts` runs it on the in-memory store (carry, cap, no
  default copies the latest row, second run writes nothing). `rollMember` (below) runs it, and `rollover.ts` wires both to
  the Drizzle store inside one transaction.

- `rollMember` (also in `roll-over-year.ts`) reads its inputs through the store too: the member lock (`lockMember`),
  their defaults (`allowanceDefaults`, which `loadAllowanceDefaults` now calls), allowance rows and booked days
  (`bookedDays`). `tests/unit/modules/roll-member.test.ts` runs it on the in-memory store; `rollover.ts` wires it to
  the Drizzle store inside the member's transaction.

**Not yet:** the admin allowance edits still call the repository functions directly rather than the store.

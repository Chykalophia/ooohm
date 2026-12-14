# balances (Tier 3)

Allowances, balances, allowance rules and the yearly rollover.

**Public API:** `@/modules/balances` (`loadAllowanceDefaults` is still the one default-reading path, `loadBalances`, rollover,
admin allowance and rule use cases), `@/modules/balances/domain` (allowance policy, allowance rules, leave type settings),
`@/modules/balances/read-model` (repository reads other modules still use directly).

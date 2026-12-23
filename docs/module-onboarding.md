# Adding a module

How to add a feature module under `src/modules/<m>/`. The decisions behind it are in
[ADR-0009](adr/0009-module-template-and-shared-schema.md); the target layout is in
[ARCHITECTURE.md](../ARCHITECTURE.md) and [the plan](architecture-plan/02-target-modules-and-tiers.md).
Modules arrive from phase A2 on; until `src/modules/` exists, new code follows the layout in `AGENTS.md`.

1. **Pick the tier.** Tier 3 only for modules with real invariants (leave, approvals, balances); everything else is Tier 2.
2. **Write the failing test or fitness check first.** The dependency rules in `.dependency-cruiser.cjs` (`no-deep-import-*`, `module-layers-*`, `module-domain-is-pure`) must stay green.
3. **Create the folders:** `ui/`, `application/`, `infrastructure/`, `index.ts`, `README.md`, plus `domain/` when there are pure rules.
4. **Move code as a rename.** Moves, import rewrites and a temporary re-export, nothing else; never mix a move with a behaviour change.
5. **Keep `index.ts` the public API:** use cases, queries, DTO types and policies. Never a Drizzle row or anything from `infrastructure/`.
   Put the plain types a use case returns in `application/dto.ts` and map rows to them; a `read-model.ts` names each
   export it needs instead of `export *`. `tests/architecture/no-rows-exported.test.ts` (F11) checks every public entry.
6. **Check auth** runs inside the action pipeline and the use case, and that a DTO is returned, not a row.
7. **Write the module README** naming its public API, then open one PR for the module.

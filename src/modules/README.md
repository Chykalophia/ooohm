# Modules

Feature modules of the modular monolith (ADR-0009). Each is `src/modules/<m>/{ui,application,domain,infrastructure,index.ts}`
plus a `README.md` naming its public API. Outside a module, import only `@/modules/<m>` (its `index.ts`);
dependency-cruiser enforces this (`no-deep-import-*`, `module-layers-*`, `module-domain-is-pure`).
How to add one: [docs/module-onboarding.md](../../docs/module-onboarding.md).

Live modules: [`reports`](reports/README.md) and [`organisation`](organisation/README.md) (levels so far), both Tier 2.

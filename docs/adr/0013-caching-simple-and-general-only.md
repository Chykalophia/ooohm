# ADR-0013: Caching only when it is simple and general

- **Status:** Accepted (2026-12-21, by the owner)
- **Date:** 2026-12-12
- **Deciders:** Peter (owner)

## Context

A handoff asked for a caching strategy. The system is small, correctness (balances, approvals) matters more than speed,
and Cache Components are off. Request-scoped memoization with React `cache()` is already used (for example
`requestAppearance` in `src/app/_lib/appearance.ts`).

## Decision

We will cache only where it is simple and general: request-scoped memoization of loaders that a page calls more than
once (React `cache()`). We will not add an external cache, a new dependency, cross-request caching of leave, approval
or balance data, or Next.js data-cache settings (`fetch` cache options, `revalidate`, `unstable_cache`). Any further caching needs its own ADR with a measured problem. No code
changes come from this ADR.

## Consequences

Stale data cannot surface in balances or approvals. Repeated loaders are cheap within one request. If a page is shown
to be slow, we measure first and then decide; this ADR is wrong if a measured slow page cannot be fixed without cross-request caching.

# ADR-0009: Module template, public API, and one Drizzle schema

- **Status:** Accepted (2026-12-21, by the owner), amended below
- **Date:** 2026-11-15

## Context

Modules need a fixed shape so that agents and people put code in the same place. drizzle-kit generates migrations
from `src/db/schema.ts`, and several modules join the same tables.

## Decision

- Template: `src/modules/<m>/{ui, application/{use-cases, queries, policies.ts, dto.ts, schemas.ts, ports.ts},
  domain, infrastructure, index.ts, README.md}`. Folders are created only when needed.
- `index.ts` exports use cases, queries, DTO types and policies. It never exports a repository, a Drizzle row type or
  anything from `infrastructure/`.
- Other code imports `@/modules/<m>` only (dependency-cruiser F9). A module may depend on another module's public API;
  the module graph must stay acyclic.
- `src/db/schema.ts` stays one file. Each module's `infrastructure/` lists the tables it owns in its README; writes to
  a table happen only in its owning module.
- Shared code used by three or more modules goes in `src/shared/` (kernel types and rules in `shared/kernel`,
  utilities in `shared/lib`, the UI kit in `shared/ui`).

## Consequences

- One file per use case keeps files small and makes ownership obvious.
- A single schema keeps migrations simple; splitting it later doesn't change SQL.

## Amendments (2026-12-21, as built)

- As built, each `index.ts` re-exports its application files, some use cases return row types (such as
  `LeaveRequestRow`), and the UI kit stays in `src/components`; there is no `src/shared/ui`.
- The target stays: `index.ts` exports no Drizzle row type. The F11 check is written with a baseline of today's row
  exports, and the baseline shrinks module by module as DTOs replace rows, like the other baselines (ADR-0012).
- `src/components` is the UI kit's home.

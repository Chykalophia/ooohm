# ADR-0014: Infrastructure as code: investigate only

- **Status:** Accepted (2026-12-21, by the owner)
- **Date:** 2026-12-12
- **Deciders:** Peter (owner)

## Context

OOOhm runs on Docker Compose, Vercel or one machine (`docs/hosting.md`, `docs/deploy.md`); deploy files live in
`deploy/`. A handoff suggested infrastructure as code. The owner asked for an investigation, with no commitment.

## Decision

We will only investigate, and we commit to **no implementation** here. Options to compare when someone picks this up:

- keep what exists (compose file, Caddyfile, systemd timer, Vercel project settings) and document it better;
- Terraform / OpenTofu for the hosts and DNS;
- Pulumi for the same, in TypeScript.

**Recommendation (not a commitment):** keep the current files for now, since the product must run on any host and the deploy surface is small.
Revisit only if we run several hosted environments. Choosing a tool or vendor needs the owner's approval.

## Consequences

No new dependency, vendor or cost. The risk is that environments drift by hand; backups and the runbook in
`docs/deploy.md` are the mitigation. This ADR is wrong if a second hosted environment appears.

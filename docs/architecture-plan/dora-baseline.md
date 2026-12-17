# DORA baseline and re-measure

Measured with `node scripts/dora.mjs [--since D] [--until D]` (needs the `gh` CLI). Run on 2026-12-15.

## Definitions, and what they stand in for

| Metric | How it is computed here | Stand-in or gap |
| --- | --- | --- |
| Deployment frequency | Pull requests merged to `main`, per week | A merge stands in for a production deployment. **Vercel deployment history was not read**, so rollbacks and deployments without a merge are missing. |
| Lead time | Median hours from a PR's first commit to its merge | None |
| Change-failure rate | Merges followed within 7 days by a PR titled fix, revert, hotfix or rollback that names them (`#N`) | Only failures that had a fix PR naming them are found; a silent rollback is not. |
| Time to restore | Median hours from the failed merge to the fix's merge | Same gap. |

The repository's history starts on 2026-11-01, so the plan's "90 days before A0" does not exist: the baseline is the
whole history before the architecture work began (2026-11-15).

## Baseline: merges to `main` up to 2026-11-15

| Metric | Value |
| --- | --- |
| Pull requests merged | 43 (2026-11-02 to 2026-11-11) |
| Deployment frequency | 32.8 per week (a launch-period burst; not a steady rate) |
| Lead time (median) | 1.1 hours |
| Change-failure rate | 1 of 43, 2.3% (#91 date picker, fixed by #93) |
| Time to restore (median) | 4.3 hours |

All history to 2026-12-10, for context: 54 merges, 9.9 per week, lead time 1.1 hours, change-failure rate 2 of 54
(3.7%; #110 was fixed by #112), time to restore 74.9 hours (a docs-only note, so not a user-facing outage). From 2026-11-15
to 2026-12-10 alone: 11 merges (3.0 per week), lead time 1.1 hours, 1 failure in 11 (9.1%), restore 145.5 hours (the same
docs note; with so few merges one case moves the rate).

## Re-measure at the end of A8: cannot be done yet

A0 to A8 (#116 to #130) are **stacked draft PRs and none is merged**, so no change from them has been deployed and
their effect on lead time or failure rate does not exist yet. What can be said now:

- The architecture PRs were not measured by this script; their size (for example #123 changes 47 files, #124 82 and
  #128 33) makes first-commit-to-merge a poor lead-time figure for them. Judge the effect on **feature** PRs after the stack
  merges.
- After the stack is merged, run `node scripts/dora.mjs --since <merge date of #116>` after four weeks of feature
  work and compare with the baseline above. Per the reference's §28: lead time not worse and change-failure rate not
  worse, else simplify the layering.
- Two things the new CI adds should show in the numbers: more checks per PR (lead time may rise by the CI time) and
  fewer escaped defects (the tenancy, RLS, e2e and size checks).

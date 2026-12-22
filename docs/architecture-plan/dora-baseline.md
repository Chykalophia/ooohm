# DORA baseline and re-measure

Measured with `node scripts/dora.mjs [--since D] [--until D]` (needs the `gh` CLI). Baseline run on 2026-12-15; re-measured on 2026-12-21.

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

## Re-measure at the end of A8 (2026-12-21)

The stack (A0 to A10, PRs #116 to #134) merged into `dev-v3` and reached `main` as #135 on 2026-12-17. Measured with
`node scripts/dora.mjs --since 2026-11-15` on 2026-12-21:

| Metric | Baseline (to 2026-11-15) | Since 2026-11-15 |
| --- | --- | --- |
| Pull requests merged to `main` | 43 | 15 (2026-11-15 to 2026-12-20) |
| Deployment frequency | 32.8 per week (launch burst) | 3.0 per week |
| Lead time (median) | 1.1 hours | 0.7 hours |
| Change-failure rate, as the script counts it | 1 of 43, 2.3% | 2 of 15, 13.3% |
| Change-failure rate, counted by hand (below) | 1 of 43, 2.3% | 3 of 15, 20% (1 of 15, 6.7%, user-facing) |
| Time to restore (median) | 4.3 hours | 72.8 hours as the script counts it; the outage below took 165 hours |

### Failures in the window

- **#115 broke sign-in on production (2026-12-17 outage).** #115 (the security-scan fixes, merged 2026-12-10 22:52 UTC)
  made every `/api/auth/*` request fail with a 500: `withClientAddress` passed Next's proxied request to
  `new Request(...)`, which reads a private field the proxy does not have. Magic links, passkeys and Google sign-in all
  failed. #140 fixed it, but #140 merged into `dev-v3`, so it reached `main` inside #135, and #135's production build
  failed (next item). Production served the fix from #141's deployment, 2026-12-17 19:56 UTC: **about 165 hours (6.9
  days) from the breaking merge**, as an upper bound, since when the outage was first noticed is not recorded.
  The script misses this one: the fix PR's base was `dev-v3`, not `main`.
- **#135's production build failed.** A test file imported by an absolute disk path, which `next build` type-checks.
  #141 fixed it 3 minutes later (2026-12-17 19:55 UTC). Production kept serving the previous deployment meanwhile, so
  this one was not user-facing, but it held back the sign-in fix. A fitness test now refuses absolute import paths.
- **#110** (a docs note on the site's response headers), fixed by #112. Not user-facing.

### Reading it against the exit criterion

The A8 criterion is "lead time not worse, change-failure rate not worse".

- **Lead time: met.** 0.7 hours against 1.1. The stack itself is one merge (#135, 593 files) and says little about lead
  time; the feature and fix PRs around it kept the same pace.
- **Change-failure rate: not met on these numbers**, 13.3% to 20% against 2.3%. Two caveats: 15 merges is too few for
  a rate (one failure moves it by 6.7 points), and the one user-facing failure (#115) merged to `main` a week *before*
  the stack reached it. What the window does show is a process gap, not a layering one: a
  fix merged into a staging branch (`dev-v3`) waits for that branch's release, and a unit test built a plain `Request`
  where Next passes a proxy. Both now have tests (#140, #141).
- **What to do (reference §28):** the "simplify" trigger is layering that slows lead time without lowering failures;
  lead time did not slow, so it does not fire. Measure again on 2027-01-18, four weeks of feature work after the stack
  reached `main`: `node scripts/dora.mjs --since 2026-12-17`. Ship production fixes straight to `main` (as #141 did),
  not through `dev-v3`, so time to restore is not tied to a release.

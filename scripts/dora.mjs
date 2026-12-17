// DORA numbers from GitHub history (docs/architecture-plan/dora-baseline.md):
//   node scripts/dora.mjs [--since YYYY-MM-DD] [--until YYYY-MM-DD]
// Needs the `gh` CLI, signed in to the repository. A merge to `main` stands in for a
// production deployment (Vercel history is not read here). Prints the four numbers and
// the pull requests behind the change-failure and restore figures.
import { execFileSync } from "node:child_process";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const since = arg("--since") ? new Date(arg("--since")) : new Date(0);
const until = arg("--until") ? new Date(arg("--until")) : new Date();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const list = JSON.parse(gh("pr", "list", "--state", "merged", "--base", "main", "--limit", "500", "--json", "number,createdAt,mergedAt,title,body"));
const repo = JSON.parse(gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
const prs = list
  .map((p) => {
    const commits = gh("api", `repos/${repo}/pulls/${p.number}/commits`, "--paginate", "--jq", ".[].commit.committer.date").split(/\s+/).filter(Boolean);
    const first = new Date(commits.length ? commits.sort()[0] : p.createdAt);
    return { ...p, first, merged: new Date(p.mergedAt) };
  })
  .filter((p) => p.merged >= since && p.merged <= until)
  .sort((a, b) => a.merged - b.merged);

const hours = (a, b) => (b - a) / 3_600_000;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const weeks = Math.max(1, (prs.at(-1).merged - prs[0].merged) / (7 * 86_400_000));

// A change "failed" when a later PR titled fix/revert/hotfix/rollback names it (#N) in its title or body.
const fixTitle = /\b(fix|revert|hotfix|rollback)\b/i;
const byNumber = new Map(prs.map((p) => [p.number, p]));
const failed = new Map();
for (const fix of prs.filter((p) => fixTitle.test(p.title))) {
  for (const n of new Set(`${fix.title} ${fix.body ?? ""}`.match(/#\d+/g)?.map((m) => Number(m.slice(1))) ?? [])) {
    const broken = byNumber.get(n);
    if (broken && broken.merged < fix.merged && hours(broken.merged, fix.merged) <= 7 * 24) failed.set(broken.number, fix);
  }
}
const restore = [...failed].map(([n, fix]) => hours(byNumber.get(n).merged, fix.merged));

console.log(`pull requests merged to main: ${prs.length} (${prs[0].merged.toISOString().slice(0, 10)} to ${prs.at(-1).merged.toISOString().slice(0, 10)})`);
console.log(`deployment frequency (merges per week): ${(prs.length / weeks).toFixed(1)}`);
console.log(`lead time, first commit to merge (median hours): ${median(prs.map((p) => hours(p.first, p.merged))).toFixed(1)}`);
console.log(`change-failure rate (merges followed within 7 days by a fix PR that names them): ${failed.size}/${prs.length} = ${((failed.size / prs.length) * 100).toFixed(1)}%`);
console.log(`time to restore (median hours, merge to the fix's merge): ${restore.length ? median(restore).toFixed(1) : "n/a"}`);
for (const [n, fix] of failed) console.log(`  #${n} ${byNumber.get(n).title.slice(0, 60)} -> fixed by #${fix.number}`);

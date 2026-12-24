## P2 - Documentation overhaul: condense the remaining wiki areas to the standard

target: 1.12.4

Owner decision, 2026-12-16 ([record](../decisions/2026-12-16/documentation-keeps-how-it-works-not-the-history.md)):
the wiki keeps how things work today, the rules in force and their reason; history is deleted.
Phase 1 (this entry's parent pull request) wrote [the standard](../documentation-standard.md), the budget
test, the French newcomer path and handover guide, the new index, and condensed `services/` as the
pilot (185k words became about 75k in 49 pages). **Phase 2 is the work below. Delete this entry when
the last area is done and the exceptions file is empty.**

### How each area is done

Follow [the standard](../documentation-standard.md): rewrite from the code outward, verify every kept
sentence, list the removed rules in the pull request, lower the ceilings with
`bun .github/scripts/tests/docs-page-budget.test.mjs --update`. Each area also gets its French
plain-language page in `docs/user-guide/` (what it is for, how it works, no jargon), linked from both
sides. One pull request per area (fewer, larger pull requests).

### Areas, sizes (words, 2026-12-16), order

| # | Area (files) | Words | Work |
| --- | --- | --- | --- |
| 1 | Pure history | about 20k | DONE: the 31 `device-readings-*` pages, both `cross-client-testing-archive*` pages, `cross-client-campaign` (23k to 3k words), `cross-client-campaign-resume` (deleted), `readings-campaign-1-10-1` (rules only), `cross-client-ios`, `cross-client-harness-findings`, `phone-comparison` and `stripe-archive` (rules only, its three cited headings kept). KEPT: the live `1.4.1` board and its runners until the stable, and `forms-capability-audit-2026-11-06` (an open entry cites its ranking and the owners answers Q1-Q8) |
| 2 | `decisions/` (154 files) | 59k | Each decision still in force becomes a rule with its reason on the page it governs; then the file goes. Last, after the area pages exist; keep `README.md` and today's records until their work ships |
| 3 | `protocols/` (17) | 270k | MLS, Graine, history, push: mostly design narrative; one page per mechanism. `channel-encryption.md`, `content-free-push.md`, `sealed-names.md` only after their open pull requests merge |
| 4 | `frontend/modules/` (25) | 560k | `chat` (132k, DONE: an index plus 17 `chat-*.md` pages, about 49k words), `calls` (73k, DONE: an index plus 20 `calls-*.md` pages, about 41k words), `forms` (65k), `posts` (49k), `auth` (45k), `reels*`, `live*`: split by feature |
| 5 | `frontend/` top level (35) | 380k | `mobile.md` (97k), `design-reference` (46k), `offline-and-weak-network` (39k), `architecture` |
| 6 | Product pages at `docs/wiki/` (about 40) | 420k | `profiles-and-access` (DONE: 55.7k to 23.8k words, an index plus 13 pages; the decision ids are mapped on the index), `legacy-compatibility` (31k), `mail-client*`, `engagement`, `bookings-chantier`, `sessions`, `spaces-and-audiences-reform`, `moderation-*`. DONE: `cotisations` (17k words became an index and five pages, about 12k words: tiers, checkout, paid-not-granted, legacy seeding, Cercle top-ups) |
| 7 | `infrastructure/` (24) and `runbooks/` | 100k | DONE (about 88k to about 41k words, excluding the two row 1 audit pages: `authentik.md` is an index plus five pages, `dev-environment-deploy.md` added) |
| 8 | CI and quality: DONE: `testing-methodology` (49k words became an index and eight pages, about 23k words: every numbered rule kept). Left: `cicd.md` (63k), `test-suite-reform`, `workflow-migration`, `ecosystem-convergence`, `development`, `durable-rules` | 330k | `cicd.md` only after the open pull requests editing it merge. `durable-rules.md` (DONE: an index plus 49 `durable-rules-<area>.md` pages, each rule one bullet) |
| 9 | `compliance/` (5) | 32k | Register of processing (24k) is a legal table: restructure, do not summarise away rows |
| 10 | `backlog.d/` (55 entries) | 116k | Each entry shrinks to what is not done; shipped detail goes |
| 11 | French plain-language pages per area | new | One short page per area in `docs/user-guide/` |

### Which can run in parallel

Rows touch disjoint directories, so 1, 4, 5, 6, 7, 9 and 10 can run at once, each in its own worktree,
if every agent repoints inbound links only (a link whose target heading disappeared). Constraints:

- Row 8 `cicd.md`, row 3 three named pages: wait for the pull requests editing them to merge.
- Rows 2 and 8 `durable-rules.md` run after the area rows, because they cite their pages.
- `docs/wiki/index.md` and the exceptions file `.github/scripts/tests/docs-page-budget.exceptions.json`
  are shared: one pull request edits the index at the end, and the exceptions file is regenerated with
  `--update` after each rebase, only if it lowers a ceiling (never hand-merged).
- Row 11 follows its area row.

### Done when

`docs-page-budget.exceptions.json` is `{}`, `docs/wiki` holds only reference pages that follow the
standard, and `durable-rules.md` fits the budget.

`docs-citations.test.mjs` (added in phase 1) fails a source comment that cites a missing wiki page, anchor
or quoted heading; its `docs-citations.known.json` lists the breaks that predate it and may only shrink.
Migrations (`.sql`) are exempt because the ledger checksums the whole file: the cited pages carry a
"Where the sections went" table instead. Each area pull request repoints the comments citing its pages.

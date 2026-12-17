# Documentation standard - what a reference page is, and how to condense one

Owner decision, 2026-12-16 ([record](decisions/2026-12-16/documentation-keeps-how-it-works-not-the-history.md)):
the wiki says **where things are and how they work today**. Memory is the changelog and git.

## Two audiences, two languages

- **Reference** (`docs/wiki/`, English): precise, readable by a maintainer and by an AI agent.
- **Guides and plain-language pages** (`docs/user-guide/`, French): what each area is for and how
  it works, without jargon. Entry point: [the newcomer path](../user-guide/index.md).

## What a reference page contains

In this order, and nothing else:

1. **Purpose** - two sentences: what this area is and what it is not.
2. **Where it lives** - the files, modules and tables, as paths a reader can open.
3. **How it works today** - the flow, the data, the contracts (routes, message shapes, settings).
4. **Rules in force** - one bullet per rule: the rule, then `because` and its reason in ONE sentence.
   A rule with no reason is a superstition; a reason that needs a paragraph belongs on its own page.
5. **How to verify** - the test, command or log line that proves the area is healthy.
6. **See also** - links to neighbouring pages and to the plain-language page in French.

## What is forbidden in a reference page

- **History.** Incident stories, "we used to", dated measurements, refuted attempts, superseded
  decisions, version-by-version narration, `(2026-11-04)` suffixes on headings. Git and
  `CHANGELOG.md` keep them.
- **Plans.** An open item is an entry in [backlog.d](backlog.d/README.md), not a paragraph.
- **A second copy** of a fact stated elsewhere: link to it instead.
- **Statements nobody checked.** Every kept sentence is true of the code now; when unsure, read the
  code or drop the sentence.
- **Private facts**: hosts, addresses, account names, people, secrets. Write "in the private
  operations notes".

## Size budget

**3000 words per page** (`wc -w`), enforced by
[`docs-page-budget.test.mjs`](../../.github/scripts/tests/docs-page-budget.test.mjs). A bigger area is
several pages with an index page, never a longer page. Pages still above the budget are listed in
[`docs-page-budget.exceptions.json`](../../.github/scripts/tests/docs-page-budget.exceptions.json)
with a ceiling. The test fails only when (a) a page that is not listed crosses 3000 words, or (b) a listed
page exceeds its ceiling by **more than 10 %**; the message names the page, its count and the limit, and the
fix is always to split the page. A listed page that shrank or now fits is not an error.
`bun .github/scripts/tests/docs-page-budget.test.mjs --update` may only **lower** a ceiling or drop a page that
fits or is gone: it never raises one and never lists a new page. Not counted: `backlog.d/`, `decisions/`, the generated `plan.md`.

## Where a new fact goes

| The fact is... | It goes to |
| --- | --- |
| how a mechanism works now | the reference page of its area (section "How it works today") |
| a constraint that held after something broke | the area page's "Rules in force", one bullet with its reason; one line in [durable-rules](durable-rules.md) pointing at it |
| an owner decision still in force | the same: a rule with its reason on the page it governs; the decision file only while the work is open |
| what changed for users, and why it shipped | `changelog.d/` fragment |
| work not done yet | `backlog.d/` entry with a `target:` line |
| how to operate something by hand | [runbooks](runbooks/) (steps only) |
| a private fact | the private operations notes, never here |

## How to condense a page without losing a rule

1. Read the page once, then list every **rule in force**: sentences with must, never, always, only,
   or a refusal. That list is the part you may not lose.
2. For each, find its current owner in the code (file and symbol). A rule the code no longer
   enforces and no test asserts is superseded: drop it and say so in the pull request.
3. Rewrite from the code outward: purpose, locations, flow, rules, verification. Do not edit the old
   text down; start from the template and pull facts in, which is how history stays out.
4. Keep the **anchors** other pages and code comments link to when the section still exists
   (`wiki-links.test.mjs` checks pages; `grep -rn "<page>.md#"` finds comments). Fix or drop the rest.
5. Put the list of removed rules and the reason of each (superseded, no longer true, stated at
   a link) in the pull request description. Reviewers read that list, not the diff.
6. Run `bun .github/scripts/tests/docs-page-budget.test.mjs --update` and the link test.

## Style

Present tense, short sentences, tables for enumerations, one fact once. ASCII punctuation, no long
dashes. A heading names a thing, not a date.

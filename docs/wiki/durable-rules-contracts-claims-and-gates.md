# Contracts the compiler does not check - claims, measurements and gates

A claim in the wiki or the backlog ("not shipped", "nothing notifies", "this lint is clean") is a contract between the writer and every later reader, and nothing executes it. A gate (a lint, a link check, a test) is a contract that a class of defect cannot return, and it is only as good as what it actually looks at. Read this before you write a status claim, record a measurement, land a gate, or close an item because a gate now covers it.

## Where the code is

- `docs/wiki/backlog.d/` and `tools/backlog-plan/plan.mjs` - entries, their `target:` line and the generated plan; `.github/scripts/tests/backlog-plan.test.mjs` checks it.
- `.github/scripts/tests/wiki-links.test.mjs` - the markdown link check.
- `tools/cross-client-harness/archive/spawn-selftest.mjs` and `tools/cross-client-harness/scriptpath.mjs` (`requireScript`) - the harness spawn gate.

## Rules

### Claims about shipping and versions

- **A claim that something is unshipped, or shipped, names a tag.** Write `shipped in vX.Y.Z` (check it with `git tag --contains <sha>`) or `merged, not in vX.Y.Z`. Because "unshipped" and any date decay silently: no gate reads prose, a merge date is not a release date, and the writer never comes back. A merged fix is not a shipped fix.
- **When an entry's whole point is a precondition of that shape ("flip the writer once the reader is the floor"), it names the tag that carries the reader and the store that still owes it.** Because a later session otherwise acts on the date and ships the downgrade hazard the sequence existed to avoid.
- **A version written into the backlog or the queue is re-derived, never copied, when you touch the line.** Because "held", "rides" and "the next release" are forecasts and a forecast is never re-read; write the tag that contains the commit.
- **A backlog entry's version is its `target:` line and nothing else writes one; the generated plan is never committed.** Because a copied roadmap table forecast packages after they shipped, and a committed plan made every open pull request conflict with every merge. An entry is planned in the pull request that writes it; a shipped version means the whole plan is re-read; a reading targets the earliest version unless it carries a checked `deferred:` blocker line (2026-12-27). Enforced by: `backlog-plan.test.mjs` (missing or unknown target). See [cicd](cicd.md#the-plan-page-is-generated-where-it-is-read-2026-11-21) and [backlog.d README](backlog.d/README.md).
- **An open item carried forward as a bare identifier is not an item: write its substance in the same commit that adds the row, or re-derive the question and measure it, and delete the row if it is closed (say what closed it).** Because an identifier whose substance never reached the repository is indistinguishable from one that means nothing, and every sweep skips it.
- **A pull request that lands a gate greps the backlog for what the gate now makes impossible and deletes those rows in the same commit; the same holds for a fix that removes a defect class.** Because an item a gate closed silently becomes work nobody can do, and a later session re-derives what CI already knew.
- **Before you describe what a set-aside change (stash, branch, patch) contains, diff the result against the base (`git diff origin/main` after applying).** Because a three-way apply merges: content already present applies cleanly, and the tests that then pass are the tree's own. The conflict count is not a proxy either.

### Claims about behaviour and measurements

- **A claim about the product is not made from one mechanism: enumerate every path that could produce the behaviour and read each one.** Because "this frame is silent" is a fact about the frame, and "nothing notifies" is a fact about the product that no single file holds (the push is decided by a separate endpoint, since the server cannot read a frame). The tell is a claim wider than the thing it was read from.
- **When a user's question contradicts an entry, check the entry first.** Because the user is describing what their phone does and the entry only what somebody inferred.
- **A proportion measured on another browser, route or session state is a shape, not a measurement; an item prioritised by a proportion waits for it to be read on the real surface.** Because a ratio moves when either term moves (the same origin round trip was a majority of a cold start on a login page and a small minority on the real route). Until then argue from what the item absolutely saves, which does transfer.
- **Ask of every owed measurement what holds the evidence and how long that thing lives; state the result as the window it really has.** Because `docker logs --since 168h` cannot return 7 days when each deploy recreates the container and its `json-file` log; either name the mechanism that outlives the container or report the real window.
- **Before answering a warning's question, check that the thing asking it should exist.** Because a warning is evidence about the component, not only its configuration: the KafkaJS partitioner warning came from a producer chat-delivery should never have had, and an env var would have silenced a line about nothing. Settle it on the running system (`kafka-topics --list`), not the source alone. See [chat-gateway](services/chat-gateway.md#rules-in-force).

### Gates

- **A clean run is not a measurement until something has failed it: put the defect in on purpose and lint through the same config before believing `0 warnings`.** Because a missing plugin, a wrong `-c`, a swallowed `ignorePatterns` and a clean tree print the same line.
- **Read what a gate's name promises against what its predicate matches.** Because `wiki-links.test.mjs`, titled "every intra-repository markdown link resolves", once matched only `*.md#anchor`, so links to scripts, source files or fragment-less pages were never checked, and the gap stayed invisible because the gate beside it was green. Enforced by: `wiki-links.test.mjs`, which now checks every relative link.
- **Write a gate as an allowlist of the property it claims, not a denylist of the spellings of the last incident.** Because a denylist over syntax is escaped by rewriting the syntax. The spawn gate (`spawn-selftest.mjs`) said "no bare string literal in argv" and a two-line helper passing a variable walked through it; the claim was that the path handed to the runtime is absolute, so it accepts `requireScript(...)`, `join(...)` and a runtime flag and rejects everything else, a variable included. Bun runs the harness, so spawned children use `process.execPath`.
- **A gate has two enumerations, what it judges and what it looks at; when you repair one, ask what the other still lists.** Because the spawn gate's pattern of which calls to judge named `execFileSync` and `spawnSync` but not async `spawn(`, so the one site spawning every runner was outside its view. Prefer the subject expressed as the thing itself (anything handing `process.execPath` an argv) over a list of function names.

## See also

- [testing-methodology](testing-methodology.md), [cross-client-campaign](cross-client-campaign.md), [cicd](cicd.md), [backlog.d README](backlog.d/README.md).

# Test gates, dev-server reloads and failure logging

This page holds the rules for tests that must give the same verdict everywhere, for CI triggers that decide whether a test runs at all, and for how a swallowed or repeated failure is logged. A newcomer should know that a green gate only counts if it actually ran on the change that needed it, and that a log line is read as a rate, not one line at a time.

## Where the code is

- `frontend/src/lib/utils/publicAppUrl.test.ts` (an environment-dependent test, now pinned).
- `frontend/vite.config.js` (`optimizeDeps.include`).
- `.github/workflows/ci.yml` (change filters, job `test-ci-scripts`) and `.github/scripts/tests/` (the whole-tree scanners, `compose-wiring.test.sh`, `auth-request-coverage.test.mjs`).
- `apps/chat-delivery-service/src/` (hourly reports, `report_accusations`), `frontend/src/lib/services/BaseMlsService.ts` (`displayNameLookupStats`).

## Rules

### Gates that must really run

- **Pin every input a test asserts about.** Because a verdict that depends on which machine ran it is one people learn to ignore: `publicAppUrl.test.ts` asserts the fallback origin (no `VITE_FRONTEND_URL`) and went red locally once `frontend/.env` existed. Fix: `vi.stubEnv`, the way the same file already pins the locale. Enforced by: `frontend/src/lib/utils/publicAppUrl.test.ts`.
- **Gate-trigger filters are decided by who READS a tree, not by who the tree reads.** Because a derived test whose input is outside its own trigger passes on the very commit that breaks it: `compose-wiring.test.sh` read a compose file the filter did not name, `auth-request-coverage.test.mjs` read every controller and both Axum routers, and a native tree that vitest files under `frontend/src/lib/mobile/` read was filtered out. Ask of every gate what it reads, and re-derive its trigger each time it gains a subject.
- **Where the honest answer is "the tracked tree", the trigger is no trigger.** Because whole-tree scanners (`no-nul-in-source`, `control-characters`, `executable-bit`, `shellcheck-scope`, `undeclared-duplicates`, `wiki-links`) cannot be given a correct filter: a pattern list that was wrong four times is the shape of the defect. `test-ci-scripts` therefore runs unconditionally; measure what the recipe costs before assuming a filter in front of it is worth having. Enforced by: `ci.yml` job `test-ci-scripts` (its comment names the scanners).

### Dev-server reloads

- **Treat a Vite dev-server page reload as an action on the app, and keep `optimizeDeps.include` complete.** Because Vite reloads the page whenever the optimizer discovers a package the list did not declare, which destroys an OIDC login mid-flight (the authorization code is single-use, so the reloaded page redeems a spent code), voids a measurement and cannot be survived by an Android WebView. Half a list buys nothing; extend it from what the log was observed to discover, never from a guess. See [development](development.md#an-incomplete-optimizedepsinclude-reloads-the-page-and-a-reload-is-not-just-slow).

### Logging

- **State a wait BEFORE awaiting it, naming what is held and what to change; account for the duration afterwards.** Because a line written only after the `await` accounts for latency perfectly and is silent on a wait that never ends, which is the case the report exists for.
- **A line that fires on nearly every operation reports a rate: say the whole sentence once per shape, count the rest, and hang the counts on the one shape that accuses.** Because a per-occurrence line for a crossing nothing can prevent (an ack cannot land before a pull already in flight) is read one line at a time and skipped. This is not demotion: the explanation is still printed, and the count answers what the sentence cannot. The model is `displayNameLookupStats`.
- **A report about a permanent state accuses each item once, in each state it reaches.** Because hourly reports that reprint the same known holes at ERROR bury the next real one. Each chat-delivery report settles its items against `report_accusations` (a fingerprint of the accused state, never a clock, never anything that moves while the defect stands still), prints only what no earlier run accused in that state, logs an item that leaves the report once, and counts known ones in one daily LOG line. The ledger answers "was this state already accused", never "is it broken". See [chat-delivery](services/chat-delivery-mls-reports.md#accusation-ledger).
- **A `catch` must not return a value the happy path also returns.** Because that deletes the failure: a throwing `onSearchAll` became `null` (also "this channel persists nothing locally") and a throwing `onRequestOlderFromPeers()` became `'unavailable'` (one of its three deliberate answers), so no consumer could separate them. Merging them in the UI is often right; the LOG must keep them apart. See [chat](frontend/modules/chat.md).
- **Check the far side's rule before writing a fallback, and write the risk down instead of covering it with a call that cannot land.** Because a joiner registering itself in the group it is being welcomed into was refused by construction: the delivery service lets only an existing member (or the creator of an empty group) change membership, so the "safety net" was redundant when it worked and a 403 at ERROR when it was needed. See [chat-delivery](services/chat-delivery.md).

### Writers and failures

- **Enumerate the WRITERS of a piece of state, not the callers of the helper, then make the helper the only writer and lock it with a test that greps the source.** Because a state with several writers drifts at the one nobody listed. See [chat-group-lifecycle](frontend/modules/chat-group-lifecycle.md).
- **A dead code path made reachable is new code: audit it before enabling it.** Because it re-opens every check the path never had. See [chat-envelope-and-events](frontend/modules/chat-envelope-and-events.md).
- **A batch of maintenance jobs catches and logs PER JOB, and subscriber isolation is a `try` per subscriber or it does not exist.** Because a comment claiming independence is not independence. See [chat](frontend/modules/chat.md).

## See also

- [development](development.md), [cicd](cicd.md), [testing-methodology](testing-methodology.md)
- [chat-delivery](services/chat-delivery.md), [chat-delivery reports](services/chat-delivery-mls-reports.md)

- **An empty rejection handler is a TAIL or it is a swallowed failure.** Before writing `.catch(() => {})`, `=> undefined` or `=> null`, ask whether it is the ONLY reader of the rejection. Another reader has it: keep it, and name that reader in a comment. A value the caller branches on: the branch logs. Nobody else reads it: `swallowed(tag, what)` (`utils/swallowed.ts`), or `readJsonBody` for a refusal's body. Do not log a tail: the failure would be said twice. `silentCatchRatchet.test.ts` holds the count per file.

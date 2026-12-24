# Testing methodology: how a result earns the right to be believed

This is about **measurement**, not about any one feature: the distillation of the harness faults that
produced a false verdict during the [cross-client campaign](cross-client-testing.md) - each a check that
reported PASS or FAIL for a reason unrelated to the application (a green check whose noise was ignored, an
invented app defect that was a selector, a verdict computed over a filtered copy of its own evidence). Every one
is a way of being wrong that survives the harness that produced it.

> **Read this before writing a check, and before believing one.** The
> [rig itself](../../tools/cross-client-harness/README.md) is the instrument; this is the epistemics. The
> rules are numbered (1-44) and the numbers are cited from source comments, so the numbers stay.

The pages below keep every rule, with its measured reason; narrative of the run that found each is cut. The
history lives in `CHANGELOG.md` and git.

## Where each rule is

| Rule | Subject | Page |
| --- | --- | --- |
| 1-4, 37, 38, 39, 40, 44 | A verdict is never computed over a projection of its evidence; actions assert the RIGHT post-condition; green and FAIL are suspect; absence is not success (exercise counts, VOID); a request sent is not answered; a throw is not a verdict; look at the client before the rig; a classifier's key belongs to the log site; a test copied beside a pinned copy of its subject; the dirty-estate sweep-and-remeasure rule; manifest and gate declarations | [verdicts](testing-methodology-verdicts.md) |
| 5, 5b, 6, 7, 8, 9, 41 | Identity not geometry (selectors, serials, tabs, clicks proven by the event, motion proofs, soft keyboard); the Vite dev origin is a new device; matcher spellings; a check establishes its own precondition; teardown restores a property; wait for the check's own repair; an undriven device is a participant | [reaching-and-state](testing-methodology-reaching-and-state.md) |
| 10-17, 35, 36 | Forgiving takes an event out of the gate, not the record; a cap is not a count; an instrument's limit wears the system's fault; windows know about replacement (redeploy, own navigation); a fix names the observer that sees it; a label discriminator; wait for the event not a delay; dating the build; build stamp and client build | [watching-time-and-builds](testing-methodology-watching-time-and-builds.md) |
| 18-34 | Checks rot with the mechanism; a verdict covers only its assertions (`checkSha`); independence; residue; prose rules; files nobody runs; escapes; outward searches; moving values; panel lifetime; a click is not a selection; a device's build; a gate that refuses without reason; constants in payloads; the concurrency window; run invalidation; the rig's host | [checks-over-time](testing-methodology-checks-over-time.md) |
| 42, 43, observation | `watch.mjs` buckets, the "expected" bar and the server observer, every check of every phase (`UNOBSERVED`, `VACUOUS`, the verdict vocabulary), classifier faults, stamps, pairs, classify the site, hand-run arguments | [observation-and-classifiers](testing-methodology-observation-and-classifiers.md) |
| (sections) | Environment traps (backend UTC, redeploys, the FCM link, MIUI, keyguard, Chrome and CDP), reconciliation, reading a repair on the wire, the observer on the wrong estate | [environment-traps](testing-methodology-environment-traps.md) |
| (sections) | COMM-18, derived build stamps, provenance fields, status without request, zero that means unread, HEAL-REVOKE settle, cadence, shade refill, notification dump, orphaned verdicts, preconditions as product verdicts, parks, server logs first, one driver per bench phone | [instrument-faults](testing-methodology-instrument-faults.md) |
| (sections) | Where a result goes, the ledger and board (`rows.mjs`), exit endings, spawned atoms, the run-and-push rule, enrolment and identity primitives, the sequencer's baseline, gate detection | [ledger-and-sequencing](testing-methodology-ledger-and-sequencing.md) |
| (sections) | Footprint criteria, epoch-fork tiles, settle predicates, HEAL-REVOKE-7, sweeping after a fix, the display-name P1, production repro on the local estate, load-flaky tests | [heal-and-identity](testing-methodology-heal-and-identity.md) |

## The rules in one line each

1. A verdict reads everything the run produced; only the report is abridged. A change log is a projection too.
2. Every action asserts it took effect INTO THE RIGHT state; validate each check as a negative control.
3. A green is wrong until its evidence says otherwise, and a FAIL too (fixture, selector).
4. The absence of a failure is not success: prove the path was exercised (exercise count beside the verdict; 0 is VOID).
5. Resolve a target by identity, never geometry; the device and the TAB are part of the identity.
5b. The Vite dev server is another origin: a tab on it is a new device.
6. A matcher tests one spelling; a watch written from the success wording only reports success.
7. A check establishes its own precondition; what establishes it belongs in the shared layer.
8. When the break is not invertible the teardown restores a property, never a snapshot; cleanup in a `finally`.
9. A check that repairs the client waits for its own repair.
10. Forgiving an event takes it out of the gate, never out of the record.
11. A cap is not a count; a summary as long as its source is unread.
12. An instrument's own limit arrives wearing the system's fault.
13. An observation window must know whether its subject was replaced during it.
14. A fix names the observer whose signal it improves, and that observer must be able to see it.
15. A discriminator carried in a label discriminates nothing; carry it as a parameter.
16. Wait for the event, never a delay; a wait that can end two ways asserts the state between.
17. Date the build before believing it; the build's own log strings are the date.
18. A check is a claim about a mechanism and rots when it moves (18b: a verdict covers only its assertions).
19. Each check is independent and owns its few scripts.
20. Residue is a claim about the app before it is a claim about the check.
21. A rule the harness writes in prose is a rule it will break: enforce at a seam.
22. A test file nobody executes reads as coverage: compare counts.
23. Code that leaves this process is data: name the last parser of every escape.
24. A search that walks outward finds a container: bound what it may land on.
25. A predicate sampling a moving value reports a frame: ask whether it settled.
26. A panel's lifetime belongs to whoever opened it: enumerate the class.
27. A click is not a selection; a gesture scoped to a subject refuses when nobody named the subject.
28. A device's build is part of its answer; a classifier must not eat its evidence.
29. A blocker is proven against the harness, never inferred from a log line.
30. A gate that refuses without a reason teaches the flag that disarms it.
31. A constant in a payload is a comment in a data field's clothes.
32. Only the thing compared goes inside the concurrency window.
33. A run is invalidated by a change to anything it consults; freeze the rig during a repeated run.
34. The rig's host is part of the system under test.
35. A build label is evidence only against a history that contains the build.
36. A client's build is read from the client; pointing at production is not running it.
37. A request sent is not a request answered.
38. A throw is not a verdict.
39. Look at the client before reading the rig; reload a stuck web client.
40. A log classifier's key belongs to the log site, not one of its callers.
41. An undriven device is a participant.
42. A classifier and its fixtures speak a dialect the server can leave.
43. A periodic report's clean sentence is seen only by the row straddling the hour.
44. A test copied beside a pinned copy adds a case, not a catch.

## Which old section went where

The section titles of the former single page, for a link or source comment that quotes one:
"A green sidebar tile does not prove the group is not epoch-forked" and "A fix that PREVENTS a state ..." and
"A termination proof ..." and "A premise a row never LIFTS ..." and "A criterion must be shown to FAIL ..." and "A
display name was used as an identity" and "Four tests that passed alone ..." and "A defect from production is
reproduced on the local estate" are in [heal-and-identity](testing-methodology-heal-and-identity.md).
"Environment traps that read as application bugs", "Reconciliation", "Reading a repair on the wire" and "An observer
pointed at the wrong estate" are in [environment-traps](testing-methodology-environment-traps.md). "One driver per
bench phone", "Read the server's logs before filing a client defect" and "The instrument destroyed the event it was
measuring" are in [instrument-faults](testing-methodology-instrument-faults.md). "Observation is part of the check",
"The bar is expected", "Classify the SITE" and "A stamp is not a spelling" are in
[observation-and-classifiers](testing-methodology-observation-and-classifiers.md). "Where a result goes", "The board
must read the ledger's NEWEST verdict", "A campaign run and a push to main are mutually exclusive" and "The IdP's
session survives an app-origin wipe" are in [ledger-and-sequencing](testing-methodology-ledger-and-sequencing.md).
Rules 38, 39, 40 and 44 ("A throw is not a verdict", "Look at the client before reading the rig", "A log
classifier's key belongs to the log site", "A test copied beside a pinned copy of its subject") moved from checks-over-time
and are in [verdicts](testing-methodology-verdicts.md).

## Standing orders

- A PHASE that does not declare a device cannot arm it; the skip names the wrong thing
  ([verdicts](testing-methodology-verdicts.md)).
- A self-test invoked by nothing is documentation: `make test-harness` (inside `make test`; CI runs it on any
  change under `tools/cross-client-harness/`) asserts the rig's own source and never touches a browser, a phone or
  production.
- Rules owed a gate (open): hashing the import graph for `checkSha` (rule 33); the shared `longestSilence`
  discriminator outside MUT (rule 34); reloading a stuck web client by default in the preflight (rule 39); a native
  and web "empty store after revocation" cell ([heal-and-identity](testing-methodology-heal-and-identity.md)); a
  device lock for bench phones ([instrument-faults](testing-methodology-instrument-faults.md)).

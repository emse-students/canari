# Testing methodology: observation and the log classifiers

Part of [testing-methodology](testing-methodology.md). Decided 2026-08-06, after two shipped bugs came out
of the logs of PASSING checks. Rules 42 and 43, and the classifier sections.

## Observation is part of the check

A check asserting only its own outcome answers "did the message arrive", never "did it arrive for the right
reasons". `watch.mjs` attaches to every client for every check and reports buckets next to the verdict:

| Bucket | Meaning |
| --- | --- |
| `errors` / `exceptions` / `badHttp` / `wsEvents` | anything here makes the run NOT clean, whatever the assertion said |
| `notable` | not an error, but it happened: `SecretReuse`, `out of bounds`, `Duplicate`, `silent ACK`, `epoch`, `GAP`, `out-of-sync`, `welcome_request`, `forget`, `revoke` |
| `stateChanges` | the client changed under the check (gateway reconnect, token refresh, session change); explains a latency or retry |
| `unexplained` | everything not on the known-benign list, VERBATIM |

A verdict is `PASS` only when the assertions hold AND the run is clean; otherwise `PASS-WITH-NOISE`. **A line
that turns out routine is ADDED to the benign list, never ignored in place**: `unexplained` keeps its value
only if it shrinks by decision. **A record saying `clean: false` says why in the same row**: MSG-10 reported a
dirty sender with `senderSevere: []` and `senderErrors: []` (the two buckets that check kept were not the two
that broke it) and its re-run came back clean, so the cause is unattributable: a re-run is not a recovery.
`dirtOf()` returns every clean-breaking bucket that is non-empty; checks record that, never a hand list.

## The bar is "expected", not "no failure", and it applies to the server too

Owner, 2026-08-13: everything, in web, mobile and server logs, must be explained and expected. **Predict,
then read**: say what the log should contain BEFORE the run; every other line is understood and written down
as benign WITH its reason, or it is a finding. There is no third bucket ("pre-existing", "probably the IPC
warming up" are where an explanation is owed).

- `srvlog.mjs` classifies every application container's `docker logs` over a run's own window into the same
  buckets; `run.mjs` calls it after every pass; `bun srvlog.mjs --since <t> --shapes` collapses
  `unexplained` and `notable` to distinct sentences. It once had an `expectedErrors` forgiveness list whose
  only member was the gateway calling a vanished client an ERROR: a mechanism existing to excuse one line
  means the LINE is wrong; the gateway classifies that reset on the error's type since 2026-09-15 and the
  bucket was deleted on 2026-09-22 ([chat-gateway](services/chat-gateway.md)). **Nothing forgives an ERROR.**
- **A rate is a measurement against a population, and a name is not evidence.** `FALLBACK_MEMBERS_CACHE` fired
  on 279 of 279 sends; kept out of `BENIGN` it proved a defect (no caller ever populated `recipients`, the
  branch was the only path a proto send had, and `messaging.durability.spec.ts` supplied recipients through
  the same dead field, so five green assertions measured a branch production never takes;
  [chat-delivery](services/chat-delivery.md)). Its replacement `MEMBERS_CACHE_REPAIRED` is matched by no rule
  on purpose.
- `call-service` logged 0 lines in 24 h; decided 2026-08-18 that it logs (invite, answer, ICE exchange,
  hangup, duration) BEFORE any CALL script: a call has two halves and each client sees only its own. Twenty
  scripts on no observer give twenty results none believable.
- **A claim about frequency needs a denominator** (N cold starts, N observations). **A measurement on a
  locked client measures nothing**: the PIN is part of starting a client, and the app must not attempt MLS
  work before a PIN has been entered (a stored PIN or biometrics count), so MLS activity before the unlock
  is a defect.

### Every check of every phase (owner, 2026-08-16), measured and not true

After NOTIF-10 reported PASS over generic "Nouveau message de X" notifications the harness was audited:
observed AND gated: MSG (11 scripts), TYPE, READ, MUT, FWD-3/4/5; recorded never gated: FWD-1/2, TAB-4/5,
HEAL-W2, SEARCH, MENTION; recorded nothing: NOTIF, NOTIF7, FWD-5, LIFE, TAB-2/3/6, HEAL, HEAL-A1, HEAL-WEB,
GRP (verdicts printed as JSON, absent from `results.ndjson`, `run.mjs` printed `done`). **An omission of
memory is not fixed by a second thing to remember**; the refusal lives where it cannot be bypassed:

- **`record()` demotes a `PASS` carrying no gated report to `UNOBSERVED`** (`gate()` is the only producer of
  `clean`). A check that cannot observe writes `unobservable: '<why>'`. Distinct from `PASS-DIRTY`; both exit
  non-zero via the `beforeExit` derivation.
- **`run.mjs` reports a job that exited 0 having written no rows** (the runner alone knows a script owed some).
- **`recordObserved()` refuses a row measured on a client the estate no longer serves** (2026-09-24): the
  ledger stamps `build` from the repository, so a tab left across a deploy writes a commit it never executed
  (TAB-1 FAILed three times on 2026-09-05 against a fix its tab never loaded). The row becomes `VACUOUS`
  (absent, not failing), beside `redeployedMidRun`. **It refuses and never repairs** (TAB-7 asserts
  `neverReloaded`). A bundle that cannot be READ is a blind spot recorded under its label, never a demotion.
  Which clients are judged is read off the PAGE (`location.origin === SITE`), not a device name; a phone is
  skipped.
- **`record()` refuses a word that is not a verdict** (2026-09-24). Two hand-kept vocabularies let `INCONCLUSIVE`
  (PIN-11) and `SETUP-FAILED` (HEAL-W2) be written and read by the reconciler as `unstated`. `verdicts.mjs`
  owns the list; `archive/verdict-selftest.mjs` pins that neither side keeps a private map and every verdict
  spelled anywhere in the rig is recognised (it names all sixteen offending sites on the pre-fix vocabulary;
  it does not see a verdict built from an expression, the throw covers those a run later).
- **The phone was the lowest level of rigour**: a keyword grep (`/\bE\b|FATAL|Exception|...|fail|error/i`) over
  logcat marks 43 lines of a 2 627-line capture that are not Canari's (39 WebView Chrome-Sync, four from
  another application). The phone's native tags are a small structured population (25 distinct shapes, all
  `D/` or `I/`): classify like the other surfaces, COUNT everything foreign (`logcatReport` in `watch.mjs`).

## Classifier rules

### Three classifier faults, each a near-miss on an existing rule

(MSG run of 2026-08-14; three of the last four additions were near-misses, not new categories.)

- **A 200 called a failure.** `badHttp` decided on CDP's `r.failed` BEFORE the status, so a 200 whose body
  load was cancelled broke `clean`. **A status code is an ANSWER**: only a request that got none is a
  transport failure; four HTTP cases in `classify-selftest.mjs` pin it, including that a 502 still breaks.
- **A report missed by a space**: `[CRON] reportQueueDepth:` camelCase against `queue depth|QUEUE_DEPTH`. Write
  a rule against the LINE, not its subject (rule 6).
- **A crawler's `[404] GET /sitemap.xml.gz`**: spelt per path, with an assertion that a 404 on a route we DO
  serve stays unexplained: an allowlist of what may be forgiven, never a pattern for what to ignore.

### Rule 42. A classifier and its fixtures speak a dialect the server can leave

The COMM-8 fix added `base=<n> active=<n>` to three server lines; four BENIGN rules and one count-based
predicate anchored on the fields either side stopped matching: every seed read landed in `unexplained`, no
window was clean, and `--repeat` could not reach pass 2 on any phase. The self-test stayed green because its
fixtures were copied from production in August: **a fixture is a RECORDING and ages as fast as the code**.
Prefer a rule whose failure leaves its subjects visible under their own name (a count-based predicate fails
as a wrong number). Widen by READING the field: `base=(\d+) active=\1` forgives equality and cannot match the
stale-base condition; disjoint spellings get disjoint branches (`base=none`). **One line, one rule, carrying
every spelling** (two rules for one line 140 lines apart go stale together).

### Rule 43. A periodic report's CLEAN sentence is seen only by the row that straddles the hour

`chat-delivery-service` runs three hourly reports; `reportQueueDepth` got a rule, `reportStrandedDeviceMemberships`
and `reportSingleHolderGroups` did not, and NOTIF-15 straddling an hour read `SERVER NOT CLEAN` for two good-news
lines. When a periodic line is classified, classify EVERY line the schedule emits (enumerate the cron
decorator's callers). **Match the CLEAN spelling, never the tag**: each report has one prose sentence for "nothing
to report" and separate `warn`/`error` spellings with a COUNT (`N pending membership(s)`, `N conversation(s) have
exactly ONE user`, `N conversation(s) have NO holder at all`); matching the tag would silence the findings.
**A report about the WHOLE estate is no row's** (2026-10-26): `reportCommitLogHealth` landed in DEV-6's window
(the cause was KILL-1's commits an hour earlier). `srvlog.mjs` takes every `[CRON] reportCommitLogHealth` line
out of each row's window (counting it in `hourlyCommitReportCount`) and the findings are judged once per run by
`bun archive/hourlyread.mjs --since <run start>` (`commitreport.mjs`), which fails the run unless: every group
named belongs to the campaign (ledger id or busiest committer); a group at the per-device threshold appears
only in an hour KILL-1 ran in, and only one; no hole, no failed report, no unknown spelling.

### A stamp is not a spelling: #742 killed every anchored rule for five days

`watch.mjs` matches `BENIGN`/`NOTABLE`/`SEVERE`/`STATE_CHANGE` against the line with its timestamp removed;
most rules are `^`-anchored. On 2026-09-16 #742 gave the console `[14:11:08.520]` (milliseconds); the stamp
stopped being removed and every anchored rule died at once. Found 2026-09-21 by NOTIF-18 (`PASS-DIRTY`, 105
unexplained lines of ordinary narration). Nothing was hidden (an unclassified line breaks `clean`) but the BAR
died: `PASS` unreachable. **The fixture list was the only witness** and every case used the old stamp, so the
test now asserts the PROPERTY: stamping a line must not move it between buckets (every fixture runs bare and
stamped; 107 disagreed pre-fix). One exported `stripStamp` replaces four normalisers and accepts the fraction
as OPTIONAL (both spellings are in the field). A claim that something is stale must name the mechanism that
would honour it and show it gone: here it existed, was green, and tested a string no client sends.

### A line that is expected is not therefore benign: the pair decides

NOTIF-18's second run (105 lines down to nine, server clean): seven native channel-push lines (`type=channel`,
`handleChannelMessage`, `absorbGraineSeeds`, `decryptProto: graine key material`) and two key-package timer
lines, none belonging to NOTIF-18: named in the SHARED classifier, not forgiven per row (**a runner names the
noise IT provokes**; noise it does not provoke is not its to forgive). **`handleChannelMessage: no seed/ciphertext
-> generic notification` is expected** (the seed travels on a SECOND push; the banner is redrawn) **and still NOT
benign**: a generic banner IS the undecrypted state the `Fallback notification:` rule treats as an ERROR, so a
`BENIGN` rule would silence a banner that stayed generic for ever. Both halves are `notable` as a PAIR (pinned in
the selftest). Before naming a line benign, ask what it would mean if the line that discharges it never
arrived. Rules are written from the call site (`CanariFirebaseMessagingService.kt`, `WebMlsService.ts`,
`TauriMlsService.ts`), never from the capture: numbers in a census are permissive, the PROSE is anchored (a
census whose shape changes surfaces, as intended).

### A sweep that cannot reach a phone is not a broken phone

The end-of-pass sweep failed twice accusing the handset (a `goto()` re-locking the PIN; then `The socket
connection was closed unexpectedly`). A devtools socket is `webview_devtools_remote_<pid>`, so any row that
kills and relaunches the app (NOTIF-18, NOTIF-15, every HEAL rung) invalidates the `adb forward`; the sweep
runs AFTER the row. It now calls the same `reviveThePhone` as the preflight. A message naming the wrong subject
costs more than a missing one: it is acted on.

### Classify the SITE, not the line: a run finds spellings one at a time

GRP x5 (2026-08-25): three passes PASS-DIRTY on one log site's three unmet spellings (pending sweep `local
conversation not ready`, `lock held by another device - skip`, welcome buffer `Buffering message for group X`).
**Each edit landed MID-RUN, which disqualifies the run that produced it** (passes against different rule sets are
not five passes of one check). When a line lands in `unexplained` the unit of work is its SITE:

1. Enumerate every log call under that tag in the file in one pass (`[PENDING]` 19 calls, `[QUEUE]` 23); read
   templates exactly and enumerate variable parts (`UnackedReason` has exactly two members, both named).
2. Measure where each spelling ALREADY lands (a throwaway probe on `classify-selftest`'s `cxOf`): half of
   `[QUEUE]` was classified by accident of a word (`reconnect`).
3. Pin every spelling in `classify-selftest.mjs`, including those already right.
4. Name those left deliberately ruleless, and why, in the block (the `console.error` siblings that must keep
   breaking `clean`, a fallback whose meaning is that the primary failed).

**Check the LEVEL the app writes at**: `console.warn` has its own reported, non-breaking bucket, so a defect
named at `warn` is silent until a `SEVERE` rule claims it (`[QUEUE] endBulkIngest for window N, which is not
open - ignored (closed twice?)`; an unpaired close can strand the message pipeline).

### A hand-run instrument reproduces the automated one only with its arguments

GRP pass 3 reported the server clean; `bun srvlog.mjs --since <window>` by hand reported two `unexplained`
lines. `run.mjs` calls `srvReport(window, { subjects: [...SUBJECTS] })` and `isThirdParty` opens with `if
(!subjects.length) return false`, so two `No push token for user=<a user the run does not drive>` lines filed
`third-party` by the pass had nowhere to go for a CLI call naming no subjects. Both reports print the same
buckets and neither states its subject list. A number is only evidence for the question its instrument was
configured to ask: re-run a window with the pass's subjects, or read the pass's `third-party=30` line.

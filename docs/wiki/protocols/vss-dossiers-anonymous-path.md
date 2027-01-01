# VSS dossiers (part 2) - the anonymous path, the cost of a log, what the server learns

Second half of [vss-dossiers](vss-dossiers.md), split to stay under the page budget: the first page holds the design (why not MLS, primitives, encoding, keys, the referent chain, the signed log).

## The anonymous path

- Routes under `/api/public/vss/`, on `canari.emse.fr` only, the page included: the legacy names pass through a third-party
  edge that would read the access token. `VssEnabledGuard` answers a 404 on any host but `FRONTEND_URL`'s, and
  the legacy name sends every page navigation to the canonical one. The shared host's reverse proxy still writes
  its access line for these routes ([backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)). No cookie, token, account header or app identifier; a separate
  HTTP client on phones, so no connection is shared with the signed-in traffic. No access log and no
  client address forwarded by our nginx.
- **The pages leave no trace either.** nginx answers `/vss` with the prerendered shell, asking frontend-ssr
  nothing and logging nothing; it logs no content-hashed chunk; and a referer on `/vss` reads as the home page in
  any OTHER request's line. `access-log-redaction.test.mjs` holds all three. In the app, this code and the core log
  at debug only, which the exportable log never keeps, and that log hides every `/vss` path (`appLogRedact.ts`).
- **Attachments** use their own anonymous blob routes, padded, deleted with the dossier
  ([vss-attachments](vss-attachments.md)). The messaging's media routes require a session and would
  name the depositor.
- **No push for an anonymous dossier.** A push token is the account's device, so storing one beside a
  dossier would name its author in the database. The app checks its dossiers when
  their page is opened, not at every launch, which would pair the two traffics day after day.
- A proof of work per deposit, over a challenge the server seals to the hash of that very `open`, to an
  hour and to its price. Nothing remembers it: one `open` creates one dossier. **The price rises with the
  flood**: 18 zero bits (about a second on a phone), one more for every 30 reports FILED in that
  dispositif this hour, up to 24. A refused report counts for nothing, or forgeries would close the scheme. A challenge
  bought before the rise is refused (`price-rose`, the app pays again), and each report is judged on the
  place it takes in the hour, so sending them all at once gains nothing. It is a cost, not a guarantee: a
  graphics card pays it in seconds.
- At 500 reports in an hour a dispositif refuses, for the disk's sake: an error is logged and the app shows
  the emergency contacts. The counter lives in Redis, so no row dates a report.
- The code's locator and token travel in the BODY, never in a URL. A wrong token and an unknown locator
  get one answer. An anonymous request that succeeds logs nothing, nor one that lost a race and
  is about to succeed: a log line has a time.
- Plaintexts are padded to the next of 1, 4, 16, 64 KiB, then multiples of 64. Rows carry the ISO week
  and no finer time, default timestamp or serial id.

## How much a log takes

The server's policy, not a rule of the format (`vss-room.ts`). One wall for everybody would be a weapon:
whoever filled the log first would stop every removal and every exclusion. Counted from the log, never
over a clock:

| | Ordinary entries stop at | One writer's share | Beyond that |
| --- | --- | --- | --- |
| Chain (2000) | 1200 | 150 and 256 KiB, unless root | two-person acts to 1600; the root, `leave` and removing one's own phone to the end |
| Dossier (2000, 48 MiB) | the referents together: 1400, 4 MiB | 700, 2 MiB | handovers to 1800, 44 MiB; the depositor alone to the end, their messages to 1950, 46 MiB |

- **No wall applies to a new key over a reader who left** (`forced`), per entry: it cannot be repeated
  without another departure, which the chain or an exclusion records first, so each departure adds about
  readers x 1201 bytes per dossier, bounded by the chain's room. Why the sizes: [vss-sealing](vss-sealing.md#sizes-and-ceilings).
- The referents' total never counts against the depositor, whose share starts again with a new code.
- An admission is a handover when it gives a key the reader LACKS, the first time that writer admits them. A
  rekey often names a newcomer first: they hold the last key and not the past, so "holds the current key"
  is no test, in the app either (`owed_admissions`).
- Faults and the repairs that follow have their own share, 50 a writer: a full talk must not stop a repair.
- An account has 20 phones over its life, whoever added them, unless the root adds one: each phone come and
  gone costs every dossier two entries nobody may refuse.

An entry that changes nothing is refused as `idle`: a fault told twice, a rekey when nobody has left
and no fault is reported, an admission that gives nothing. A read answers about 1 MiB at a time with the log's length, and is asked again
from there.

## What the server still learns

Stated, because the promise is exact: how many dossiers a dispositif has, their entries and size
classes, each week of activity, and WHO READS each, so whom a depositor excluded. An excluded referent
is answered as if the dossier did not exist: no row, no count, no notification. A SIGNED report is
checked by each referent phone against the keys the server lists for the signing device, and named
by a lookup under `/api/vss/`. No line keeps either request (no access log, no id in a service's
log), and an anonymous report makes the phone ask both about its own account, which evens out their
number only: a server watching LIVE sees who asks and about whom, so the depositor who signs is named
to the referents, and to such a server. A live request has a
network address, which Canari does not keep and the network in front of it may. A server watching live
could match an anonymous request with the same phone's other traffic. It can withhold: a hole inside a log is detected, and a missing tail is
noticed by the depositor's page, within a visit ([below](#the-depositors-page-notices-a-cut-off-log)). And a depositor's WEB page is served by
the server, with or without an account: the app is safer, and the page says so.

## The depositor's page notices a cut-off log

Owner, 2026-12-29 ([decision](../decisions/2026-12-29/vss-the-depositor-page-notices-a-cut-off-log.md)):
within one visit, the page remembers the last entry it saw and warns, discreetly, when the server serves fewer.
No key, no signed format and no route changes: a log is only appended to, so the entries stay chained and
signed, and a hidden tail leaves nothing to verify. What the page can check is its own memory.

- **What it remembers**: the entries it already read (`OwnDossier.#entries`), in the page's memory.
- **How**: every read starts at the LAST entry held, not after it (`tailStart`), and the server's announced
  `length` is kept (`readLog`). `judgeTail` (`frontend/src/lib/vss/tailWatch.ts`) answers `shorter` (the
  length is below what was held, or the entry is not served) or `forked` (another entry where the last held
  one was). A page that held nothing is never flagged.
- **What follows**: the page keeps what it saw, applies nothing of the contradicting read, sets `tailCut`
  (sticky until the page closes) and logs at warning level. The depositor sees one muted notice
  (`vss_tail_cut`), no technical word, nothing to do: they may let a referent know another way.
- **The limit, decided (owner, 2026-12-29)**: nothing is kept on the device between visits (decision of
  2026-12-19), so a tail hidden from a depositor who returns later is not detected.

## The texts that are sealed or signed

JSON with a version, `v: 1`; a reader that does not know the version says to update, never shows it as empty.

- **The report**: `{v, answers, identity?}`. `answers` is keyed by question id. `identity` is `{account, device, signature}`:
  the account's device key over `identity_bytes`, which names the dispositif, the dossier's depositor key, the account
  and the device, so it fits no other dossier.
- **A message**: `{v, text}`.
- **The document the chain publishes**: `{v, names, welcome, emergency, questions, acknowledgement}`. Its SHA-256 is
  the chain's `form`. `names` maps each account to a name and is signed, never taken from the server: swapping two
  names would have a depositor exclude the wrong person.

## Where each part lives

- `frontend/mls-core/src/vss/`: the rules, the only implementation a client trusts. `tests.rs` holds every attack of the reviews.
- `frontend/mls-wasm/src/vss.rs`: the depositor's bindings, used on the web AND in the apps, which ship that
  module already. Refusals cross as bare codes.
- `frontend/mls-core/src/vss/referent.rs`: a referent device's keys from the stored secret, the memory of
  a log (`reconcile`: never shorter, never different), the cards, and the views the screens read.
  `frontend/src-tauri/src/commands/vss.rs` is its only caller: the keys stay in the native process, the
  logs a phone holds are under `vss/<account>/` in the app data directory, and a release build refuses
  to mint a key outside a phone. `frontend/src/lib/vss/referent/` is the WebView side.
- `frontend/src/lib/vss/`: `anonymousApi.ts` (the only way to the public routes), `scheme.ts` (a scheme judged
  from its chain and the pins), `deposit.ts`, `ownDossier.svelte.ts`, `identity.ts`. `vss.test.ts` runs them on
  the built core against `vss-depositor.json`, a case Rust wrote.
- `apps/social-service/src/vss/`: the store, and **a second copy of the RULES** (no key, no decryption). It
  has to judge as the apps do: the server decides who is SERVED a dossier from its log, so a referent
  who sealed a new key to themselves alone would otherwise hide it from their colleagues. No client relies on
  it, and it refuses what would be void.
- `frontend/mls-core/tests/fixtures/vss-vectors.txt` keeps the two copies equal: Rust wrote it, and both
  suites give every entry its verdict and every point of the chain its readers. An attack on one copy is
  added there first, and must fail the other. `vss-story.txt` is a whole
  case in real bytes, which the server's integration spec receives in order.
- Tables: migration 222. Routes: `/api/public/vss/` (depositors, all of them) and `/api/vss/` (referents, and
  the creation of a dispositif by an administrator, who gets nothing else). Both write no access line.
- A deleted account keeps its opaque id in the signed chain, and in the dossiers that exclude it: changing
  an entry would void every later one. **It also stays in post**: reports keep being sealed to that person's
  phones until a referent removes them. The referents' space must say so (slice 3b).

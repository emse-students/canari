# VSS dossiers - the cryptographic design (v3, 2026-12-17)

**Status: the core, the server, the depositor's side and the referents' space are built (slices 1, 2 and 3a).** What the scheme is for, and every product decision:
[vss-reporting](../vss-reporting.md). This page is the only copy of HOW a dossier is sealed, who can
open it, and what the server still learns. v3 answers three deep reviews, the last one of the code.

**Specified here and NOT built yet**: the referents' notes log, the CHECK of the
identity signature and the verdict recorded on it, the attachment routes, any real pin, showing each side the last entry the
other had seen, and handing back to a restored server the entries it lost (the referents' routes take
only an account's own entries).

**The adversaries**: a server under somebody else's control, which reads and rewrites every row,
answers what it likes and sees every request; a malicious or departed referent; a thief with a
referent's unlocked phone; somebody coercing the depositor.

## Why a dossier is NOT an MLS group

The first design (2026-12-15) said "one MLS group per dossier". It was refused on reading what
Canari measured about MLS ([dm-vs-community-encryption](dm-vs-community-encryption.md)):

| What a dossier must do | MLS | A dossier key |
| --- | --- | --- |
| A new referent reads the WHOLE past | never: epoch keys are deleted; a peer must re-send every message | re-seal the dossier's keys to them: a few hundred bytes |
| An anonymous depositor comes back with a CODE, on any device | impossible: the state is on the lost device | the code derives the keys that open the dossier |
| A reader absent for weeks | must replay every commit in order | reads the log |
| Forward secrecy | yes, and it is exactly what the first two rows must defeat | no |

Forward secrecy is given up, and the product had already given it up: the referents keep the readable
history for years. Two other things MLS gave are rebuilt below: agreement on WHO is a reader at each
point (the quoted chain head) and on WHICH key was handed out (the commitment).

## Primitives

Ed25519 with strict verification, HPKE (X25519, HKDF-SHA-256, AES-128-GCM) with its own `info`,
XChaCha20-Poly1305 for content with a fresh random 24-byte nonce per sealing, HKDF-SHA-256, SHA-256.
All are already in `mls-core`'s dependency tree. Everything is Rust, one implementation for the web
and the phones.

## Encoding

`lp(x)` is a 4-byte big-endian length then `x`; integers are big-endian; ids are their raw bytes;
account ids are UTF-8, lowercased. Every signed or hashed structure begins with `lp(label)`, so none
can be replayed as another, nor into MLS
([why](channel-encryption.md#212-the-v2-primitives-wp-g2-2---written-tested-wired-to-nothing)).

- An **entry** is `body || signature(64)`; the signature covers `body`; the entry's hash is SHA-256 of
  both. `body` carries the previous entry's hash, zeros for the first.
- **An entry that breaks a rule is VOID, never fatal**: it keeps its place in the hash chain and has
  no effect: it moves no head, raises no alarm, triggers no rekey. **The rules are frozen per label**: changing one needs a
  new version, or two app releases would disagree on who is a reader. Three cases stop the replay instead: a
  broken hash chain, an entry whose frame does not parse, and a type or version this build does not know
  ("update the app"). A client
  judges its own entry before sending it.
- **A signature is valid only if the STRICT verifier says so**: a public key or an R of small order is
  refused. OpenSSL accepts both, so the server checks them by hand; otherwise it would keep an entry
  every app ignores, and the two would disagree for ever on who is a reader.
- A **seal** is exactly 80 bytes (KEM output 32, key 32, tag 16), with no length before it. Any other size
  does not parse, so only a text can be large.
- A **head** is `(length, hash)`: the number of entries, and the hash of the last one.
- A plaintext is `lp(text)` then zeros up to its size class.
- **A writer that loses the race for a number starts again from the replayed state**: it decides again
  whether its intent still holds, then re-encrypts under a new nonce. Re-signing alone is forbidden.

## Keys

- **Referent device**: an Ed25519 pair (its public key IS the device's id) and an X25519 pair, minted
  for VSS alone. The phone stores ONE random 32-byte secret in its keystore (`vss_referent_<account>`)
  and derives both: HKDF-SHA-256 with the salt `canari-vss-referent-v1`, `info` `sign-seed` then
  `hpke-ikm` (`referent::device_keys`). Frozen like the rest: another derivation is another device. The secrets are sealed under a random key held by the phone's secure hardware, never
  one derived from a short code. **Referent keys exist only in the phone apps, and the referents'
  space refuses to open in a browser**: the web app's JavaScript is served by the very server this
  design distrusts, and one trapped page would export the keys to every dossier.
- **Follow-up code**: 130 random bits as 26 Crockford base32 characters and one Crockford check
  symbol (the value mod 37). Input is uppercased, `O` read as 0, `I` and `L` as 1, separators dropped. The
  17 bytes (value left-aligned, six zero bits) are the HKDF input, with the salt `canari-vss-code-v1`
  and one `info` per output: `locator` (16 bytes), `access-token` (32, the server stores its SHA-256),
  `sign-seed` (32), `hpke-ikm` (32). Both modes have a code. It cannot be recovered, and the screen says
  so before sending. **It never enters a sealed or sent byte, a log or a URL.**
- **Dossier key**: 32 random bytes per GENERATION. Each is published with its commitment
  `SHA-256(lp("canari-vss-key-v1") || dossier || generation || key)`, and a reader refuses a key that does
  not match it, so everyone holds the same key or knows they do not.

## The referent chain

`body = lp("canari-vss-chain-v1") || dispositif(16) || seq(4) || prev(32) || device(32) || type(1) || lp(payload)`.

Two levels of authority. **Strong** means the root alone, or TWO distinct CONFIRMED referents: one
appends `propose(action)`, the other `approve(hash of that proposal)`, and the action is judged and
takes effect at the approval. A referent is **confirmed** when the root added or confirmed them, for
that period in post only: somebody who leaves and returns starts again.

**A proposal works once.** It is void at the approval if the phone that made it is no longer in post
(a thief's proposal dies with the stolen phone), if its author withdrew it, or if ANY strong action took
effect since it was made - its own included. Without that, an old approval would be a permanent single-person key.

**A new device consents, and its id is never reused.** Every entry adding a device carries that device's own
signature over `lp("canari-vss-device-v1") || dispositif || lp(account) || sign key || HPKE key || platform`.
An id seen before in the chain is void, and so is adding an account already in post.

**A sealing key must take a seal.** The seven low-order X25519 points (top bit ignored) make every HPKE seal
fail, so one such device in the list would stop every report. A device, an `open` or a `rotate-depositor`
bringing one is void. `vss-dead-keys.txt` holds both copies to it; it was added under the same label because no
chain existed yet (2026-12-17).

| Action | Authority |
| --- | --- |
| `genesis` (name, demonstration flag, creating administrator, root account, root device) | the root device, entry 0 |
| `add-referent` (account, first device) | any referent in post (cooptation) |
| `confirm-referent` | the root |
| `add-device`, `remove-device` of one's own, never the last | a device of that referent |
| `leave` | any referent but the root |
| `publish-form` (hash of the form, resources and acknowledgement) | any referent in post |
| `withdraw-proposal` | its proposer |
| `add-device` for another (the lost phone), `remove-referents` (one or several), `succeed-root` (to a referent in post) | **strong** |

- A single referent therefore cannot add a device in somebody's name, remove a colleague or take the
  root, and a puppet they coopted does not count as the second signature.
- After a succession the former root is a confirmed referent like another. The root cannot leave or be
  removed: it hands over first. If the root is gone and fewer than two confirmed referents remain, the
  chain cannot be repaired from inside, and a new pin is the recovery.
- Removing a referent shows whom they coopted and can remove them in the same act.
- Every device entry carries its platform, so a key claimed outside an app is visible to all.

**Pins.** Each app release compiles, per dispositif open to real deposits, the genesis hash and a
**checkpoint**: the length and hash of the chain at that date. A chain that does not contain both is
refused. A pin is compared with the root's own screen before it enters the source, never copied from
the server. Without a pin only a dispositif whose GENESIS says demonstration accepts deposits, under a
banner. The checkpoint bounds a rollback to the INSTALLED release, and is how the right branch is chosen if a root
key is stolen.

**Cooptation is face to face.** The server would relay the newcomer's keys and could swap them, so it
relays nothing: two QR codes pass between the screens. The INVITATION (`canari-vss-invite:<dispositif
hex>:<length>:<head hex>`) is on the referent's screen. **A referent phone keeps no chain on the
server's word alone**: the first one it remembers must contain a head it learned elsewhere - that
invitation, or the genesis it signed itself as root - and a chain served before any such head is shown
nowhere and kept nowhere (`not-anchored`); a head recorded later is checked at every sync until a chain
holding it is kept. The CARD (`canari-vss-card:<dispositif hex>:<base64 of lp(account) || device card>`)
is on the newcomer's; the referent's phone signs from what it scanned, and refuses a card whose device
did not consent to that account there. **For a lost phone BOTH signers scan it, the approver
included**: a card is only its device's own word, so the approval of a proposed `add-device` carries
the card the approver scanned and is refused unless it names that very device and account
(`referent::chain_action`). The genesis signs what an administrator typed and the server serves, so its
confirmation shows the name, the demonstration flag and the creator before it is signed.

**The journal names a referent only for an entry their device signed**: an unparsed or unsigned entry
is nobody's, since anybody can put another device's id in front of garbage.

**Memory.** A client keeps the signed chain, not only its head: it refuses a shorter or diverging one,
and hands the missing entries back to a server restored from a backup. Dossier logs are kept the same
way, by the referents' apps and by the depositor's if they keep the dossier on their phone. A depositor who
keeps nothing still holds the chain while the page is open, and refuses one that does not go on from it.

## A dossier is one signed log

`body = lp("canari-vss-dossier-v1") || dispositif(16) || dossier(32) || seq(4) || prev(32) || chain length(4) || chain
hash(32) || author(32) || generation(4) || type(1) || lp(clear) || nonce(24) || lp(ciphertext)`.

Everything before `lp(ciphertext)` is the associated data. `dossier` is
`SHA-256(lp("canari-vss-dossier-id-v1") || depositor's public key)`, so a returning depositor refuses
any log but their own.

**The quoted chain head decides who was who.** Each entry names the chain state it was written under;
it never goes backwards along the log, and the author must be in post AT that head. A removed referent's
past entries stay valid, and nothing they sign after a later head is quoted is. A head LONGER than the reader's chain means "fetch the
rest"; a fork alarm is raised when the hash differs at a length the reader holds, or when the rest
cannot be had. Both are asked of current readers alone: a stranger's entry is void before its head is read. The honest server accepts an entry only if it quotes the CURRENT head, checked in the
same transaction as chain appends, so nothing new is sealed to somebody just removed.

**Owed readers** is a function of a chain head and the log's exclusions: the depositor, and every
device in post that is not BLOCKED for this dossier. It is defined on admissions, not on people:

- each device has **vouchers**: the devices that signed its admission (both, for a two-person act).
  When the root confirms a referent, it vouches for the devices that referent has then AND brought
  themselves, never for one others added in their name, NOR for one such a phone added after it. A
  referent may be confirmed again;
- a device is blocked if its account is excluded, or if it has vouchers and ALL of them are blocked.
  The genesis device has none and never receives any, whoever confirms its account: it would come to
  depend on them. A voucher who has left still counts, and each is judged as it stood at the
  entry it signed, so the rule only looks back and always ends.

So an excluded person gains nothing by coopting a friend or adding a phone in a colleague's name, root
or not, and an honest newcomer loses nothing when whoever coopted them graduates. Exclusion names the ACCOUNT and is for ever,
through departures, returns and successions. The account that is root at the quoted head may not be
excluded; somebody excluded BEFORE becoming root stays so. An `open` that no referent could read is void, so a report is
never filed for nobody. Excluding later may leave none: the app says that nobody reads the dossier.

**The devices the depositor keeps.** Every admission leads back to somebody, so excluding whoever founded
the scheme would block everybody they alone brought. `open` and `exclude` therefore carry a sorted list
`kept` of device ids that the depositor was SHOWN and trusts: each must be in post at the quoted head and
not belong to an excluded account, or the entry is void. A kept device is not blocked through its vouchers;
an excluded account always is. It launders nothing: a phone or a puppet the excluded person adds later is
not in the list, root or not. The app asks only when an exclusion would block others, and lists PHONES, so
one added in a colleague's name by others stands out. The list is also the remedy for such a phone,
which never counts as its owner's own.

**A current reader** is one named in the current generation's seals, by its rekey or a later `admit`.

| Entry | By | Effect |
| --- | --- | --- |
| `open` | depositor | exclusions, devices kept, generation 0 sealed to exactly the owed readers, the sealed answers |
| `message` | any current reader | chat |
| `admit` | any current reader | seals to ONE owed reader every generation the writer HOLDS, and lists the numbers it lacks; void only without the current one |
| `exclude` | depositor | names an account, the devices kept, and is itself a rekey, in one entry |
| `rekey` | any current reader | generation n+1 |
| `rotate-depositor` | depositor, old key AND new key | a new code's public keys, locator and token hash, a rekey without the old ones, and every earlier key sealed to the new code |
| `seal-fault` | a reader | says that the key sealed to it does not match its commitment |

- A generation's seal list must equal the owed readers at the quoted head, sorted by reader key, or the
  entry is void: nobody can be left out or slipped in. An `open`, `rekey`, `exclude` or `rotate-depositor`
  carries the number of the generation it creates; any other entry, the current one.
- Only `open` and `message` carry a ciphertext; the others have an empty one and a zero nonce.
- **Before sealing**, a writer appends a `rekey` if the current generation has a reader no longer owed.
  This is read from state on every write. Any referent's app that meets such a dossier does it too, so
  a removal is followed up even in dossiers the remover cannot read. An owed reader not yet admitted
  blocks nothing.
- **`rotate-depositor` carries a signature by the NEW key** over
  `lp("canari-vss-rotate-v1") || dispositif || dossier || new sign key || new HPKE key`. The new key no longer hashes to the
  dossier's id, so this is what stops a server from presenting a dossier of its own making to whoever
  comes back with the new code. The server swaps the locator in the same transaction. If its answer is
  lost, the resend under the old code gets a 404: the app tries the NEW code before it believes that. Whoever rotates
  first locks the other out, which the screen says.
- Each seal is HPKE to one reader, its associated data being
  `lp("canari-vss-seal-v1") || log label || dossier || generation || reader key`; the key commitment carries the log label too. Seals are trusted because the signed entry contains them.
- `state`, `consent` and the export record come with the life-cycle slice, under new types.

**Identified mode**: inside `open`'s ciphertext, the account's MLS device key signs
`lp("canari-vss-identity-v1") || dispositif || dossier || lp(account) || lp(device) || depositor's public key`. It holds against
every other user, not against a server that publishes a false device key, which is what BasicCredential
is worth everywhere in Canari. The device key may leave the server years before a
dispute, so the first referent's app to check it records the key and the verdict in the log.

**Referents' notes** (their private tags) are a SECOND log per dossier, same format under the label
`canari-vss-notes-v1`, opened by the first referent who writes one, with its own key sealed to the owed
referents and never the depositor, and never served on the depositor's routes. Exclusions live in the
main log, so every notes entry also quotes the MAIN log's head, never going backwards, and owed is
judged from it. A referent's app that meets an `exclude` rekeys the notes at once: the first thing an
excluded person must not read is a tag naming them.

**The acknowledgement** is no entry: the depositor's app shows it from the text the chain signed, next
to its own copy of the code. An entry repeating the code would hand the referents the depositor's keys.

## The anonymous path

- Routes under `/api/public/vss/`, on `canari.emse.fr` only, the page included: the legacy names pass through a third-party
  edge that would read the access token. No cookie, token, account header or app identifier; a separate
  HTTP client on phones, so no connection is shared with the signed-in traffic. No access log and no
  client address forwarded by our nginx.
- **The pages leave no trace either.** nginx answers `/vss` with the prerendered shell, asking frontend-ssr
  nothing and logging nothing; it logs no content-hashed chunk, whose name says which page wanted it; and
  in the line of any OTHER request, a referer on `/vss` reads as the home page. `access-log-redaction.test.mjs`
  holds all three. In the app, this code and the core log at debug only, which the exportable log never
  keeps, and that log hides every `/vss` path (`appLogRedact.ts`).
- **Attachments** use their own anonymous blob routes, padded, deleted with the dossier. The messaging's
  media routes require a session and would name the depositor.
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
| Dossier (2000, 16 MiB) | the referents together: 1400, 4 MiB | 700, 2 MiB | handovers and owed rekeys to 1800, 14 MiB; the depositor alone to the end, their messages to 1950, 15 MiB |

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
is answered as if the dossier did not exist: no row, no count, no notification. A live request has a
network address, which Canari does not keep and the network in front of it may. A server watching live
could match an anonymous request with the same phone's other traffic. It can withhold: a hole inside a log is detected, a missing tail
is not, so each side is shown the last entry the other had seen. And a depositor's WEB page is served by
the server, with or without an account: the app is safer, and the page says so.

## The texts that are sealed or signed

JSON with a version, `v: 1`; a reader that does not know the version says to update, never shows it as empty.

- **The report**: `{v, answers, identity?}`. `answers` is keyed by question id, as a Canari form's.
  `identity` is `{account, device, signature}`: the account's Canari device key over `identity_bytes`, which
  names the dispositif, the dossier's depositor key, the account and the device, so it fits no other dossier.
- **A message**: `{v, text}`.
- **The document the chain publishes**: `{v, names, welcome, emergency, questions, acknowledgement}`. Its SHA-256
  is the chain's `form`. `names` maps each account to a name: swapping two names would have a depositor
  exclude the wrong person, so they are signed and never taken from the server.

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
  from its chain and the pins), `deposit.ts`, `ownDossier.svelte.ts` (coming back with the code),
  `identity.ts`. `vss.test.ts` runs them on the built core against `vss-depositor.json`, a case Rust wrote.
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

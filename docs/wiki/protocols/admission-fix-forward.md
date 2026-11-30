# The admission rule's fix-forward - the design, the slices, the gate

**What this page is.** The design of the P1 chantier that brings back, safely, the refusal #2815
shipped and the owner disarmed on 2026-10-31: a group conversation refusing an external commit by a
user who holds no leaf in its tree. The mechanism as it stands today (the verdict, the count, the
member-side card) is on [mls-protocol](mls-protocol.md#who-admits-a-new-person-2026-10-23); the
plan's entries are [the fix-forward](../backlog.d/p1-the-admission-rule-fix-forward.md) and the
later slices it links. This page is the only copy of the order and of the gate.

## The end state

A new person enters a GROUP conversation only through a member's Add - the owner's rule of
2026-10-23 ([principes](../../principes.md), principle 1: your messages are yours, and nobody joins
your conversation without a member letting them in). Concretely, all of these hold at once:

1. **No legitimate client produces the entry.** A device whose served tree holds no leaf of its
   account ASKS a member (the card "X veut rejoindre la conversation", step 2's) and waits; it never
   builds the external commit. In a 1:1 nothing changes: the peer IS the conversation, and the
   entry of its own peer stays legitimate (`direct-peer`).
2. **Every member refuses it, deterministically.** `judge_external_commit` (a function of the tree at
   the base epoch and the commit alone) answers `Uninvited`, and the commit is not merged - on every
   member device, the same verdict at the same epoch.
3. **A refusal leaves nothing permanent.** It is per account, never device-wide, and lifted by a
   person (a member's Add) or by a fact (the group moving past it) - the unfreeze path.
4. **A refusal never drops a frame.** It may stop a recovery; it may not ACK a conversation's
   messages away.
5. **No member can split or freeze the group with it.** Every client allowed to connect refuses the
   same commit (the floor is the refusing build), so an older client merging it while its peers
   refuse is impossible, and a member enrolling a second account to freeze a conversation meets a
   refusal that freezes nothing (3 and 4).

## The gate that lifts the refusal

> A conversation may refuse an entry no member made only once nothing legitimate produces one.

"Nothing legitimate produces one" is a TEST and a MEASUREMENT, both named:

- **The test** (slice 3): a client at the emission build, in a GROUP conversation, on a served tree
  that answers `no-leaf-of-user`, builds no commit and asks a member - pinned on `externalJoin` and
  `requestReAdd`, one case per seat reading that reaches the door (`unhonoured-seat`, `not-pending`,
  `no-device-row`), and in `mls-core` by the three legitimate producers of `admission_policy.rs`
  (each asserting today that the entrant's standing is `NoLeafOfUser`).
- **The measurement** (read on production, read-only): once `minClientVersion` is the emission build
  and that floor has served **14 days**, BOTH words are zero for a group conversation since the
  floor was raised:

  ```sql
  -- (a) The entrant's own word: no client at the floor emitted a group entry.
  SELECT kind, count(*) FROM uninvited_entries
  WHERE kind IN ('entrant-unhonoured-seat', 'entrant-not-pending', 'entrant-no-device-row')
    AND "firstSeenAt" >= '<the day the floor was raised>'
  GROUP BY kind;

  -- (b) The members' word: no `new-person` entry of a group conversation, the pre-038 link seats
  -- subtracted IN the statement. `pre038` is their pair list (group, user cut to eight characters,
  -- as the row holds it), kept in the private operations notes and loaded as a temporary table.
  SELECT count(*) FROM uninvited_entries u
  JOIN dm_groups g ON g.id = u."groupId" AND g."isGroup"
  LEFT JOIN pre038 p
    ON p."groupId" = u."groupId" AND p."userCut" = split_part(u."entrantUserDevice", ':', 1)
  WHERE u.kind = 'new-person' AND p."groupId" IS NULL
    AND u."firstSeenAt" >= '<the day the floor was raised>';
  ```

  (a) alone is NOT the gate: an entrant's report is at-most-once per session and never retried, so
  a lost report reads as zero. (b) is what a lost report cannot hide - every member device reports
  the same entry - and (a) is what names the path when (b) is not zero. Zero rows on both is the
  gate. A row of (a) is a legitimate path the emission side missed (its kind names the seat reading
  to close next); a row of (b) not explained by (a) or by the pre-038 list is either a client that is
  not ours or a legitimate path neither word names - the refusal stays disarmed until it is read.
  `entrant-direct-peer` and `direct-peer` are not in the gate - a 1:1's own peer is never refused.

Every `new-person` row a MEMBER writes after the re-arm is then, by construction, an entry no client
at the floor made - the population the refusal exists for - except the pre-038 link seats, which are
subtracted by their pair list ([mls-protocol](mls-protocol.md#the-count-is-a-table-uninvited_entries-migration-053-2026-11-17)).

## The slices, in order

Each slice is one pull request (or one reading) that moves toward the end state with no step back,
and says what it proves.

| # | Slice | Proves | Version |
| --- | --- | --- | --- |
| 1 | **The entrant's own word**, classified at the throw (built 2026-11-25, below) | which legitimate path produces each entry, and how often; which member `new-person` rows a client at this build explains | 1.8.1 |
| 2 | **The member side, read and floored** - the card for a seat that is not an ask (built 2026-11-19); its rig reading on a constructed state ([read 2026-11-26](#slice-2s-reading-on-a-built-state-2026-11-26)); `minClientVersion` raised to it once both stores serve it (**met 2026-11-29**: the floor reads `1.8.3`, and slice 2 shipped in `1.7.1`) | every client allowed to connect can answer an ask, so an asker never waits for ever | 1.8.1 |
| 3 | **The emission side**: `no-leaf-of-user` in a group conversation asks a member, never self-joins ([built 2026-11-30](#slice-3---the-emission-side-built-2026-11-30), [entry](../backlog.d/p1-admission-fix-forward-the-emission-side.md)); then its floor | the gate's TEST; after 14 days at its floor, the gate's MEASUREMENT | 1.8.4 |
| 4 | **The unfreeze path**, designed here first ([entry](../backlog.d/p1-admission-fix-forward-unfreeze-and-never-drop.md)) | a refusal is lifted by a person or a fact, per account | 1.10.0 |
| 5 | **Never drop frames, the floor at the refusing build, the re-arm** behind the gate ([same entry](../backlog.d/p1-admission-fix-forward-unfreeze-and-never-drop.md)) | the end state | 1.10.0 |

Slices 1 and 2 have no dependency on each other. Slice 3 needs slice 2's floor (an older member asks
nobody). Slice 5 needs slice 3's measurement at zero and slice 4 built.

## Slice 1 - the entrant's own word (built 2026-11-25)

**The gap it closes.** The count members write (`uninvited_entries`, migration 053) says THAT an entry
happened and how each member classified it (`new-person`, `returning`, `direct-peer`,
`unvouched-device`). It cannot say WHICH of the three legitimate producers made it - a skipped
KeyPackage, a user whose only device was revoked and swept, an only leaf evicted on a standing seat
- because a member sees only the commit. The entrant knows, at the moment it decides to commit. A
distinction carried in prose by a reader is one only that reader makes: it is classified where the
decision is taken, as a type.

**The three answers, from the engine.** `external_join_is_a_further_device -> bool` (whose `false`
meant two different things) is now `MlsManager::external_join_standing -> ExternalJoinStanding`
(`welcome.rs`): `OwnLeaf`, `FurtherDevice`, `NoLeafOfUser`, read off the very GroupInfo the commit
is built on - the tree every member's `judge_external_commit` reads, so the entrant names the class
its members will put the commit in. WASM and Tauri hand the word (`own-leaf`, `further-device`,
`no-leaf-of-user`) and `parseExternalJoinStanding` types it; an unknown word throws, which the join
already reads as "the tree could not be read" and builds nothing. This is also the predicate slice 3
decides on.

**Nothing about the join changes.** `externalJoin` under `asAFurtherDevice: 'ask'` (the conversation
door) still refuses a further device and still joins on the other two. The standing is read on EVERY
conversation join, whatever the caller asked (a key group is exempt: an external commit is how every
member enters one) - so no call site can forget it, and a caller that shares another's flight gets
it. That covers the **D1 further-device self-join** (`requestReAdd` after a `stored` answer,
`welcomeOwed: 'ask'`): the fresh base it builds on may no longer hold the account's other leaf,
and then it IS an entry no member made (review of #4078). A join ACCEPTED on `no-leaf-of-user`
returns `{ joined: true, enteredWithNoLeafAtEpoch }`. `requestReAdd`, the only
caller that knows the conversation's kind and the seat reading that opened the door, reports it once
per session (`reportOwnUninvitedEntry`, `uninvitedEntry.ts`) under the entrant's own kind:

| `kind` | Read from | The producers it can be |
| --- | --- | --- |
| `entrant-direct-peer` | the row is a 1:1 | the peer whose KeyPackage was skipped at creation; a peer whose only device went - legitimate for good |
| `entrant-unhonoured-seat` | group; this device's row `pending`, nobody owes it a Welcome | a seat whose KeyPackage an Add skipped; a pre-038 link seat; a row demoted out of `active` |
| `entrant-not-pending` | group; this device's row `active` | this device was in the group and lost its only leaf while its row stood (the evicted-only-leaf path) |
| `entrant-no-device-row` | group; the account seated, this device without a row | a new device of a user whose every leaf went (the revoked-and-swept path) |

The group kinds name the seat reading as it is - a fact the device holds - never a guess at the path;
the right column is what each can be.

**Same table, same key, so the two words pair.** `POST mls/uninvited-entry` takes the four
`entrant-*` kinds; for them the server takes the `entrant` from the authenticated caller, never from
the body - a device speaks only for itself. The row's key is `(group, entrant, epoch, kind)`, the
members' own, so a member's `new-person` row and the entrant's row for the same entry share
`(group, entrant, epoch)`. No migration: `kind` is `VARCHAR(32)`, the longest word is 23. The rows
hold nothing a member's row did not (the entrant's shortened user id and device id), so the
retention, the erasure and register entry C13 cover them unchanged. A server older than this client
counts the word as `kind=invalid` - which cannot happen in practice: production is deployed with the
stable before any store serves the client.

**Its reading** - owed once the stable carrying slice 1 has served 14 days of production, read-only,
two statements:

```sql
-- How often each legitimate path fires, by the entrant's own word.
SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'entrant-%' GROUP BY kind ORDER BY 1;

-- Which member rows a client at this build explains: entrant_kind NULL is an entry no client of
-- this build reported (an older build, a lost report, or a client that is not ours).
SELECT m.kind AS member_kind, e.kind AS entrant_kind, count(*)
FROM uninvited_entries m
LEFT JOIN uninvited_entries e
  ON e."groupId" = m."groupId" AND e."entrantUserDevice" = m."entrantUserDevice"
 AND e.epoch = m.epoch AND e.kind LIKE 'entrant-%'
WHERE m.kind NOT LIKE 'entrant-%'
GROUP BY 1, 2 ORDER BY 1, 2;
```

Counts only go in the repository; the pairs stay on the server.

**A modified client can INFLATE the entrant's word**, never forge another device's: the server takes
the entrant from the authenticated caller, the reporter must be a member of the group, the route is
throttled per user, and a row lives 90 days. So (a) can be pushed UP, by a member about itself, and
the reading reads it that way: an `entrant-*` row with no member row on the same `(group, entrant,
epoch)` is a claim nobody saw - counted apart, never taken as a legitimate path; only a pair is.
Inflation can only hold the gate shut, never open it.

**What it cannot see, said so nobody reads it as a proof.** A report is at-most-once per app session
and never retried (the members' rule), so an unpaired member row is "not reported", never "not
legitimate", until slice 3's floor makes the legitimate emission impossible by construction. And a
client that is not ours says what it wants: the entrant's word sizes the honest paths, it never
excuses an entry.

## Slice 3 - the emission side (built 2026-11-30)

**Its prerequisite, met.** An asker waits for a member who can raise the card for a seat that is not
an ask (slice 2, first shipped in `v1.7.1`); `minClientVersion` reads `1.8.3` on both estates since
2026-11-29 ([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
so every client allowed to connect answers an ask.

**The door, decided where the fact is known.** `externalJoin` takes a third caller option,
`asANewPerson: 'ask'`, beside `asAFurtherDevice` and `welcomeOwed`. With it, a served tree whose
standing is `no-leaf-of-user` answers `{ joined: false, reason: 'no_leaf_of_user' }` - read on the very
GroupInfo each attempt fetches, BEFORE the commit is built: no verdict window is opened, no state is
dropped, nothing reaches the commit gate. Only the caller knows the conversation's kind, so only it
asks: `requestReAdd` passes it for a GROUP (`meta.isGroup`, read and never defaulted) on BOTH joins it
makes - the first one, and the D1 further-device self-join, whose fresh base may have lost the
account's other leaf between the two reads (`{ welcomeOwed: 'ask', asANewPerson: 'ask' }`). A key
group never passes it (an external commit is how its members enter), and a 1:1 never does: its peer
IS the conversation, so its entry stays legitimate and is still reported `entrant-direct-peer`.

**The ask, and nothing else.** On `no_leaf_of_user` the device sends a NEW PERSON'S `welcome_request`
(`sendWelcomeRequest(groupId, { asANewPerson: true })`) - never `selfJoinIfNobody`, because a user
with no leaf has nothing in the tree to vouch for it
([mls-availability-no-holder](mls-availability-no-holder.md#decisions-taken-2026-10-31)) - and
returns. A member online is shown the card (`handleWelcomeRequest` -> `askAMemberToAdmit`, slice 2);
with nobody online the server keeps the ask for every member's next connection.

**The fact travels with the ask (review of #4297).** The ask carries `asANewPerson`, and
`notifyWelcomeRequest` handles it as an invitation link's (`awaiting`) ask: NO `welcome_request_pending`
push (an Android phone's background answer would only refuse a user with no leaf `newcomer`, after a
lock, a key-package fetch and a load - on every member's phone, on every re-ask), its START /
candidate / `NO_PEER_ONLINE` lines said at the 1st, 10th, 100th repeat (`ask=new-person`), never read
as a self-joining further device, and the no-holder facts asked without their history fetch. The flag
only makes the server do LESS for the asker, so it needs no proof: a client lying with it loses its
own background answer. And EVERY ask now removes the copy it queued before (`LREM` then `RPUSH` on
`pending_welcome_notify:<member>`, the same frame bytes, in one `MULTI`/`EXEC` so two racing asks
cannot interleave), so a member reconnecting after a long wait drains one frame per asker, not one per
re-ask.

**A phone still woken refuses it before the lock, and remembers it.** A pre-slice-3 asker (or any
other wake) can still reach a phone's background path for a new person. Step 0 of
`processWelcomeRequestBackground` now calls `nativeWelcomeRequestRefusedBeforeTheLock`
(`welcome_request_refused_before_the_lock`, `mobile/background.rs`), cheapest first and all BEFORE the
lock and the key-package fetch: the two flags (`foreground-active`, `warm-process`), the known-refused
ledger, then `user_holds_leaf` on the loaded `mls.bin`. A user with no leaf is refused `newcomer` and
written to the ledger (`{digest, newcomer: true}` under `group|target`), so the next push for the same
bytes answers `newcomer-known` from the ledger without loading the group. A user who holds a leaf goes
on to the prepare, which is HANDED the manager loaded here when the bytes it reads under the state
lock have the same digest (one slot, taken once) - so `mls.bin` is decrypted once, and an unreadable
one is said once, by the prepare's `state-unreadable`. The Kotlin side logs an exact token set
quietly (`preLockRefusalIsOrdinary`), never a prefix. Pinned by
`a_new_person_is_refused_before_the_lock_and_remembered_against_the_bytes`.

**The ask is put once per state where the seat stays asked without it - and on every pass
elsewhere.** On an `unhonoured-seat` reading (a `pending` device row with no Welcome queued and no Add
in flight), the answer (`stored` or `forwarded`) is recorded against what it was put on - the group's
epoch pair and the seat reading (`askedAsANewPersonAt`, `${base}/${active}|${reading}`, `recovery.ts`).
While both stand, the pass reads the pair and the seat (a Decline removes the seat and ends the wait)
and skips the base fetch, the standing read and the ask: the same join would read the same tree. A
member's Add moves the pair; a pair moved, a seat reading changed, a new session
(`resetReAddCooldowns`), a peer coming online (`forgetProvenDeadEnds`) and the group becoming joinable
(`cancelReAdd`) each drop the record, and the door is read again. A refused ask, no answer, or a
server that sent no epoch pair records nothing.

**Why only that reading** (review of #4297): the record is safe only where the seat does not depend on
the ask reaching anyone. Every member's own sweep reads the group's `pending` rows (`actions.ts`) and
raises the card for one with no leaf (slice 2), so a `forwarded` ask its member's next sweep took down
(`settleSweptJoinRequests` deletes a card the sweep did not raise again) or a `stored` ask past its
24 h comes back from the row. An `active` row (`not-pending`) or no row (`no-device-row`) is read by no
sweep: there a forwarded ask lives on one member's screen until the next sweep, the server stores
nothing, and in a quiet group the pair never moves - a record would leave the person waiting the whole
session with no ask standing. So on those readings the ask is put again on every pass of the cadence,
as before; this is also why the further device's record was removed ([recovery ladder](mls-recovery-ladder.md)).

**The asker is told the truth.** The conversation used to show `chat_waiting_own_device` (the add
"happens by itself"), false for a person only a member can let in. A typed state,
`newPersonAsk.svelte.ts`, makes `ChatArea` show `chat_asked_as_new_person_notice` instead ("Un membre
doit t'ajouter à cette conversation : ta demande a été transmise..."). It is SET FROM EACH PASS'S
OUTCOME: up on an ask the server took, down on a refused or unanswered ask, on any other outcome of
the join, and wherever the record is dropped (a move, a peer online, `cancelReAdd`, a new session) -
so it never claims an ask that is not standing.

**One ask per pass on the D1 path.** Reached from the D1 self-join, the further device's first ask
(`selfJoinIfNobody`) was already put this pass; a `no_leaf_of_user` on the self-join's fresh base puts
no second one. It logs "the next pass asks as a new person" and returns, and the next pass's first
join reads the same tree and puts the new person's ask. The cost, said: that ask reaches the members
ONE CADENCE LATER (`RECOVERY_TIMEOUT_MS`, about a minute), in a case that needs the account's other
leaf removed between the two reads of one pass.

**What the reporting becomes.** `enteredWithNoLeafAtEpoch` can now be set only by a join that did
not ask as a new person, which from `requestReAdd` is a 1:1. The report stays for every kind: a
group `entrant-*` row from a client at this build is the door failing, and statement (a) of the gate
is what names it.

**The test that pins it** (the gate's TEST): `BaseMlsService.externalJoin.test.ts` (built nothing,
submitted nothing, no window opened; decided again on a retry's fresh base; the D1 join refused on a
base with no leaf of the account and let in on one still holding it), `recovery.test.ts` (one case per
seat reading that reaches the door - `unhonoured-seat`, `not-pending`, `no-device-row` - asking once
as a new person with no self-join; the D1 self-join putting no second ask and the next pass asking; on
an unhonoured seat the record held while the pair and the seat stand and dropped on a pair move, a seat
reading change, a peer online, a joinable group, and never written for a refused ask or without a
pair; on an `active` row or no row a forwarded ask put again on every pass; the notice following each
pass's outcome; a 1:1 unchanged, its D1 self-join included), the server's
`messaging.no-holder-facts.spec.ts` (a new person's ask stored with no wake, one queued copy per member,
`LREM` before `RPUSH` in one `MULTI`, never read as a self-joining further device), and
`mls-core/tests/admission_policy.rs`, where the three group producers (a seat whose KeyPackage was
skipped, a user whose only device was revoked and swept, an only leaf evicted on a standing seat)
read `NoLeafOfUser` and are brought in by a member's Add and Welcome, while the 1:1 peer still enters
and is merged. The evicted case comes back as THE SAME device, under the key its members pinned: a
member's Add refuses a package naming a known device under another key (`SignatureKeyChanged`), and a
device that lost its identity comes back under a new id instead.

**The rig rows read it too.** `archive/admitcard.mjs` (ADM-11, ADM-12) keeps its request-stage fault
as a WITNESS, one rule per row group (`admitCardFaults`, scoped by `bodyIncludes`): on a client at this
build it catches no external commit in that row's group, and the row fails on one it does catch. A
silent witness proves nothing by itself, so each row also reads the new device's own
`[READD] <g8>... externalJoin -> no_leaf_of_user` for its group (`noLeafReadLines`). ADM-11 no longer replays a kept commit after the Decline - there is none; the server's
`403 NOT_A_MEMBER` for a removed seat was read on 2026-11-26.

**Owed.** The rig reading of ADM-11/12 on dev once a pre-release carries this (`1.8.4-alpha.8`); the
production count below, read before the stable; then
`minClientVersion` raised to the stable carrying it once both stores serve it, and after 14 days at
that floor, [the gate's measurement](#the-gate-that-lifts-the-refusal).

**The count read before the stable** (read-only, on production's chat database), the gate's baseline
so the measurement 14 days after the floor has a number to fall from:

```sql
SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'entrant-%' GROUP BY kind;
```

## Slice 2's reading on a built state (2026-11-26)

**Why the state is built.** S15 (2026-11-20, [device-verification](../device-verification.md#the-readings-of-2026-11-20-s15-171-alpha7-content-free-push-on-the-mi-9t-the-miconnect-terms-stage-the-admission-card-not-reached))
revoked a member's devices three times through the product and never saw the card: the new device was
added as a FURTHER device by a member whose tree still held the revoked leaf, or it entered by its own
external commit before anyone was asked. Both are the rule working - the card's precondition is a
person with no leaf AND no automatic Add - so the reading needs that state made on purpose, each fact
read before the next step is taken. `tools/cross-client-harness/archive/admitcard.mjs` does it (rows
ADM-11 and ADM-12, judges in `admitrows.mjs`, [the rig's README](../../../tools/cross-client-harness/README.md)):

1. W6 (an owner device) creates two group conversations with the fifth test account (W9, its only
   seat) and the peer; the person's one device holds a leaf in both.
2. W9's origin is wiped and the account signs in again WITHOUT unlocking: a session cannot revoke its
   own device (`409 OWN_DEVICE`), and the web client mints and registers its device only past the PIN,
   so this session revokes the old device while nothing of a new one exists to be added.
3. The run waits until no device of the person is active in either group while the roster seat stands
   (`noLeafPremise`; a member device's stray-leaf removal commits it).
4. The PIN is entered: a new device enrols. A request-stage fault answers its external commit `503`
   before the server sees it (and keeps the bytes), so it falls back to asking a member. This is what
   slice 3 will make the client do by itself; the reading is of the MEMBER side only.

**What was read** (dev, clients `1.8.2-alpha.9`; runs 7, 9, 10 and 11 of the evening, all reaching the
same facts; run 11, the final one, judged both rows PASS-DIRTY - every own assertion and every invariant held, and the dirt is info and debug narration of the two web seats the rig has not catalogued, no warning or error. Run 10 failed only the no-unexplained-refusal invariant, on the identity provider answering `503` while it restarted during the sign-in):

| Row | Read |
| --- | --- |
| ADM-11 | W6 showed the card in the group ("X veut rejoindre la conversation") and logged the ask (`[JOIN_REQUEST] ... asks to join`); Refuser was answered `removed` (the member's line: "declined - their seat, not an invitation-link ask, is removed"); the server's roster no longer held the person and no device of theirs was left; the kept external commit, sent again from the person's device, was refused `403 NOT_A_MEMBER` (`committer_not_member`), with the gate's `REJECT` line |
| ADM-12 | W6 showed the card; Accepter admitted the person (an active device seat), their new device listed the conversation and read the message sent after, once |

**What it showed beside the question.** The ask is raised for EVERY group the person holds a seat
with no leaf in, at once: the member's first pass raised it for the earlier runs' groups too (eight
in one sweep), which is the rule (a seat that is not an ask, absent from a confirmed tree), not a
leak. And a navigation in the instant after a first PIN reloads an enrolment in flight: the next
document finds a device id with no saved state and rotates it (`[MLS] Rotating device identity
(saved state lost ...)`, then the abandoned id retired server-side) - the rig now waits for the new
device's KeyPackage before leaving the page.

**What it does not read.** The client's own door: the external commit is held back by the fault, so
nothing here says the client stops building it - that is slice 3's TEST, and the rig reads it since
([slice 3](#slice-3---the-emission-side-built-2026-11-30)). Nor a phone: the card is the
same component on every platform, and the reading owed was the rig's.

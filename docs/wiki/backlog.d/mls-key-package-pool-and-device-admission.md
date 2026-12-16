## P2 - MLS key-package pool and device admission

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - the KeyPackage pile in the MLS state only grows: 467 bundles, 1.1 MB, rewritten by every checkpoint (owner web log `1.8.3`)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`, `load_or_create: state composition`: the web device's state holds
`KeyPackage 463x1095883B` on 2026-11-27, then 465, then 467 (`1105348B`) on 2026-11-28, beside 174
groups, and every checkpoint rewrites all of them. A bundle is written once and deleted only when it
is claimed or expires; the unclaimed bundles a device handed out are reclaimed only by the 84-day
expiry ([key-package-pool](../protocols/key-package-pool.md)).

**Owed:** prune the bundles that no server row can still hand out (the device asks the server which
of its published KeyPackage refs are still in the pool, and drops the private halves of the rest),
then measure the pile again. Shrinking the pile is option (a) of the open question
[should the KeyPackage pile leave the blob every checkpoint rewrites?](../open-questions.md#decision-owed---should-the-keypackage-pile-leave-the-blob-every-checkpoint-rewrites),
and it is safe by its two assertions (`mls-core/tests/key_packages_are_separable.rs`).

### P2 - a device at the account's device limit runs a refused key package round at every external join


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

`DeviceLimitReachedError` is TERMINAL by its own docblock (`mlsDeliveryApi.ts`: no reconnection or
wait changes an account's device count), yet every `[READD]` attempt's external join finds no
published KeyPackage and starts a new round, which mints, persists, is refused and (since the pool
forget of 2026-12-01) forgets. Measured on the bench iPhone 12 (`1.8.4-alpha.8`, 2026-11-30/12-01):
232 rounds, about 9 600 `[READD]` and 2 100 `externalJoin ... key package round FAILED` lines in one
log ring. The growth is fixed ([mobile](../frontend/mobile.md#the-extensions-memory-budget-2026-12-01));
the work is not: two checkpoints of the whole state per refused round. Owed: carry the terminal fact
from the refusal to the join gate (a device the server refused for the account's limit does not mint
again until a registration succeeds), with the test that a second join after the refusal mints nothing.

### P2 - a re-admitted device calls its own exclusion window a loss, and reconciles for it (2026-08-26, widened 2026-08-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**BUILT 2026-12-07 (draft PR, under an adversarial review), owed its two rig readings.** The design is
[the entitlement floor](../protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07):
a `past-epoch-application` frame is no loss only if the server queued it INSIDE one of the
device's own `withheld` windows (a single admission-instant floor was refused in review: it would
hide a genuine loss from before a removal); and those windows are left out of both state keys and
stated on the `history_state` frame, so a withheld message stops making the keys differ on every
connection. No migration, no clock. **READINGS OWED, on the rig: GRP-8 AND HEAL-REVOKE-5** (no
reconciliation raised for the exclusion window, no re-ask on the next connection; a fresh device
after a revocation wipe reconciles for none of its pre-admission frames). Never read "no fingerprint
repeats across runs" as "new messages". Delete this entry when both readings pass.

(The original brief, kept until then: an ENTITLEMENT FLOOR per group at every entitlement START,
re-admission AND a fresh device after a revocation wipe.) **The policy question
is DECIDED (user, 2026-10-14): a Remove holds**, and answering peers now withhold every member's
window - so a withheld message is re-asked on every connection until this floor exists; the server
side of it, membership intervals, is migration `030`
([history-reconciliation](../protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)).
A sent message is now dated by the server's receive time; only copies written before that change are
undated, and those are placed by their client clock with a one-hour margin
([measurements and the discriminator](../protocols/campaign-measured-defects.md#a-re-admitted-device-calls-its-own-exclusion-window-a-loss-2026-08-26),
[open-questions](../open-questions.md#is-a-remove-meant-to-be-durable-against-a-later-re-add)).
**`minClientVersion`:** the withholding runs on the ANSWERING device, so an answerer
on an older build still sends the window unfiltered; the guarantee is complete only once
`minClientVersion` reached `1.2.9` on production on 2026-10-29 (#1878), by [the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24). **And a known abuse, accepted with the decision:** a member can remove and re-add someone
to open an artificial window, making that span unrestorable to every new device while the person
stays; nothing tells it from a real removal.

_Context, from the former backlog section "MLS state, device healing and delivery - the defects the campaign measured":_ Open entries only; each carries a title, what is left and a link. The measurements, recurrences and
refuted readings are on [campaign-measured-defects](../protocols/campaign-measured-defects.md), the
cold-start ledger on [history-reconciliation](../protocols/history-reconciliation.md).

### P2 - Community key groups: no periodic leaf refresh and no revoked-device removal yet (2026-10-22, re-decided 2026-10-23)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Conversations refresh their leaves and drop revoked devices
([mls-protocol](../protocols/mls-protocol.md#the-periodic-leaf-refresh)). Two halves are deferred for
key groups, and they are NOT the same question:

- **The refresh.** Seeds rotate on departures only since 2026-10-22 (`graineOutboundVerdict`), and
  a refresh is not one, so it would not mint a seed by itself. Its cost is that each refresh moves
  the epoch: every sender's next send REDISTRIBUTES its seed (one frame per sender per refresh), and
  a redistributed session takes the reused caps (50 messages, 24 h FROM ITS MINT), so a session past
  a day rotates. One refresh per active device per week keeps every sender's session under a day
  old in a busy community. Owed before it is turned on: a redistribution that does not tighten the
  caps for a refresh-only epoch move (or caps counted from the redistribution), and the rotation rate
  re-measured with it.
- **The revoked device's leaf - BUILT 2026-10-27, shipped (the 400 fix, #2670, since `v1.5.1`; re-read 2026-11-11).** The key-group roster pass now asks
  `POST mls/groups/:groupId/revoked-leaves` which of the leaves it keeps belong to a revoked device
  and removes exactly those by device, staged on the published branch
  ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)).
  Owed: its run on dev, and the row that revokes a device of a community member and reads the key
  group's tree afterwards. **Its first dev run found every request refused 400** (the identity ran
  through the generic 128 bound, which every real identity exceeds) - fixed 2026-10-28, owed that
  run again on the fix
  ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)). It runs on every community load; the revoking device itself does not
  trigger a pass (not built). **Its scope is limited by the
  binding** (a key group's device rows); widening it is a schema change, approved 2026-10-27 and
  BUILT as its own draft pull request (`dm_revoked_device_groups`, chat-delivery migration 041,
  written by the revocation's purge), reaching production only with the user's yes at the stable.

### P2 - what the key-package claim fix left: the sweep claims before reading the tree, and the empty-pool WARN fires once per serve


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

The storm of 2026-11-06 and the fixes for it are in
[key-package-pool](../protocols/key-package-pool.md#a-read-is-not-a-claim---the-empty-pool-storm-of-2026-11-06):
#3060 (the sweep and the `welcome_request` answer claim one device, the own-publication read peeks),
then the account list's `?peek=1` with `listUserDevices` for every roster reader, and a claim never
shared in flight; #3799 made the pending sweep claim last (after the leaf check and the add lock). What is left, in order:

- **Owed: one production read of the `[KP] one-time pool EMPTY` rate a week after the stable that
  carries the list peek** (read-only, `docker logs` of chat-delivery-service). Installed clients
  below it keep claiming on their roster reads until they update, so the rate falls as they do; a
  rate that stays high with the population upgraded names an adder, and the line names the device.
- **Refilled on the low signal** (closed 2026-12-11, `WebMlsService.keyPackageRound.test.ts`).
  A new device admitted to more than 50 groups in one sitting empties its pool by design, and the
  rest of its Welcomes share the static row's init key.
- **The `[KP] one-time pool EMPTY` WARN fires once per serve**: 176 lines for one device on one
  night. The transition into the empty state is the fact, and the rate against the population is the
  measure. Report it once per device per empty episode, plus an hourly count against the devices
  served, once the refill-while-connected item has made an empty pool rare. Today the line is the
  only witness, so it stays as it is.
- **P3 - `awaitOwnKeyPackagePublished` peeks once per group**: about 131 requests on the connection
  measured here. Remember `published` until the next key-package round settles, and peek again only
  then.

### P3 - A device id is held by one account, checked before the insert and not by an index (2026-10-22)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Registration refuses a device id another account holds (`device_id_taken`) by a read before its write; `key_package` is unique on the pair only, so two concurrent registrations of one id by two accounts could both pass. Production held 0 shared ids on 2026-10-22, and a client mints its id per account. The fix is a unique index on `key_package."deviceId"`, a migration of its own. Re-read 2026-11-11: still no such index (`key-package.entity.ts` is unique on the pair); before the migration, the shared-id count is re-read on production, since a unique index fails to build on one duplicate.

### P3 - A fresh device's own KeyPackage read answers 404, and every browser prints it red (DEV-1, `1.4.1-alpha.3`, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

`awaitOwnKeyPackagePublished` (`BaseMlsService.ts`) reads `fetchDeviceKeyPackage(self)` before an
external join, and on a device that has not published yet the delivery service answers 404 with its
typed reason. The client reads it correctly as "absent" and waits for the round - but the browser
prints `Failed to load resource: ... 404` at `error` level on EVERY fresh device, which no needle may
forgive (a 404 elsewhere on that path is a real loss). Wanted: the own-publication read answers
`200 {held:false}`, an answer and not a failure. The same endpoint serves a PEER's package to
`processPendingInvitations`, whose typed 404 (`deviceKeyPackage.ts`) must not change, so the fix is a
read of one's own publication rather than a new status on the shared one; old clients that read the
404 get a [legacy-compatibility](../legacy-compatibility.md) row with its removal date. Until it lands
the DEV rows stay `PASS-DIRTY` on this line, named.

**Seen again on DEV-6 of `1.4.1-alpha.6` (2026-10-26)**, on the second minted device. The 404 is
that device's read of ITS OWN package: the URL names its own device id. It is not a read of the
revoked first device's package. It is followed by
`[MLS] externalJoin b8ea5710... finds NO KeyPackage published for this device (absent) and no round
running - starting the round` at `warn`, which is the same item. It is not a separate finding about
revoked devices.
Re-read 2026-11-11: still real - no own-publication read exists; the shared route still answers the typed 404. Re-read again 2026-12-11.

### P3 - Nothing on screen says a community's keys are pending on this device (review of #4086, 2026-11-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A key-group frame whose handler keeps failing is kept in the MLS state and holds every later frame
of its group in server order ([mls-desync-prevention section 11](../protocols/mls-desync-prevention.md#11-client---a-key-group-frame-is-kept-until-its-handler-succeeds-2026-11-25)).
The device then reads that community's new messages late, or not at all, until the handler
succeeds, and the only trace is the log: the `handler refused a frame` line (error from the third
failed run) and the `keeps unhandled` fragment of the seed-request lines. Nothing tells the member.
Owed: a quiet per-community signal ("des cles sont en attente sur cet appareil"), through
Paraglide, read from `describeKeptFrames` / `keptFramesOfGroup` - an event when a kept frame is
noted or forgotten, never a poll. Not trivial: it needs a reactive surface from the MLS layer to the
community header, which nothing provides today.

### P3 - re-registering the PIN verifier: two readings are left (2026-09-04)


Built on main (2026-12-13): the pushed `pin_reset_elsewhere` frame, the durable salt-fingerprint check on reconnect and on return
(`pinResetElsewhereSuspectedImpl`), the re-seal while the old key is in memory, and the gate's `local_state_sealed_before_reset`
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).

**Owner decision, 2026-12-13:** a device LOCKED during a "forgot PIN" reset is NOT rescued: a reset deliberately cuts the old PIN
everywhere, and it starts fresh from the backup or the other devices. Rejected: keeping the old salt, and a second at-rest copy of the
device key under the recovery code. A PIN CHANGE (same salt) keeps its old-PIN recovery. A re-seal killed half way is
[its own entry](mls-state-ownership-native-checkpoint-and-resume.md#p2---a-re-seal-killed-half-way-leaves-stores-under-a-key-nothing-derives-2026-12-02).

What remains, nothing buildable:

- (a) a vault login (web) writes no sealing-salt record; this closes as users PIN-unlock (wiki note);
- (b) the production count of members in that state, a read-only table query for the lead.

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.

### P3 - The device notices trust the server's word on a key's age (review of #2791, 2026-10-31)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Not built; two edges of one mechanism (`isNewToItsOwner`, `KeyFirstSight`,
[mls-protocol](../protocols/mls-protocol.md)).

- **A lying server suppresses the in-app notices.** A false old date, or the key listed undated,
  reads as old, so neither "X a ajouté un appareil" nor the in-app owner alert is written. Only the
  Android native owner alert holds. Narrowest hardening for the owner's alert on every platform:
  persist the own-account key fingerprints `preclaimOldOwnDevices` sees at this device's
  registration, and alert on any later own key outside that snapshot whatever its age - heals of old
  own devices stay quiet, since they are in it. Contact lines have no client-side proof: accepted.
- **An erased account's leftover leaf reads as `unknown`, hence new.** Erasure deletes the key
  history (`DeviceSignatureKey`, `internal.controller.ts`), so a fresh install meeting such a leaf
  before it is collected writes a false "X a ajouté un appareil" - `unknown` has no date, so the
  7-day window does not bound it either.

### P3 - The key-group seat lock: what it does not yet carry (2026-10-22)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Every seat-creating write (a commit's committer and its admits, a key group's publisher) and every
eviction share one per-group advisory lock, and a seat claim is the group's own generation,
`dm_groups."seatGeneration"`, which every eviction moves (chat-delivery migration 036; a claim an
unrelated eviction overtook refuses the whole commit with a retryable 409 `SEAT_CLAIM_OVERTAKEN`).
`dm_seat_evictions` only names a key-group departure in progress, and an erasure deletes its rows;
every key-group departure, account erasure included, goes through one function and
records its outcome in `distribution_departures` (social migration 108), which the hourly drain asks
for ([channel-encryption](../protocols/channel-encryption.md#wp-21-and-the-gate-it-had-nowhere-to-live)).
Both migrations are applied by the release's deploy before the new containers start, and may ride the
next stable (user, 2026-10-22). The first-writer-wins race runs against PostgreSQL in CI
(`distribution-departure.integration.spec.ts`), and chat-delivery's seat lock orderings too
(`seat-lock.integration.spec.ts`, `test-chat-delivery-integration`). A rejoin after a lost second eviction
waits for the hourly drain, by design ([channel-encryption](../protocols/channel-encryption.md#wp-21-and-the-gate-it-had-nowhere-to-live)).
Owed: (1) the counts of `[KEY_DISTRIBUTION] second eviction FAILED`, `departure ABANDONED`,
`abandoned departure NOT settled`, `first eviction named NO departure`, `DEPARTURE_SUPERSEDED`,
`route NOT written`, `ROUTE_NOT_RESTORED`, `SEAT_GONE_NOT_QUEUED`, `REJECT seat_claim_overtaken`
(by `seat=committer|admit`, and how many in an ordinary conversation), `reason=no_key_package`
(`ADMIT_REFUSED`, `REFUSED` and `REJECT committer_not_member`), `[INTERNAL_DELETE] ... route(s) no
seat stands behind outlived the cuts above and were removed` and `[SEAT_DRAIN]` outcomes on dev then production, expected near 0 (the
unnamed line only during the deploy itself); (2) the latency of a key group's commit with admits
(the questions are asked in parallel, one round trip) measured on dev. Re-read 2026-11-11: log
counts on the hosts, not taken by the triage; re-read again 2026-12-11.

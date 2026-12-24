## P2 - MLS key-package pool and device admission

target: 1.12.4

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - the KeyPackage pile in the MLS state only grows: 467 bundles, 1.1 MB, rewritten by every checkpoint (owner web log `1.8.3`)

**Wrong:** the web device's state held `KeyPackage 467x1105348B` beside 174 groups (owner log `1.8.3`, 2026-11-28), and every checkpoint rewrites all of it. A bundle is deleted only when claimed or expired; unclaimed bundles already handed out are reclaimed only by the 84-day expiry ([key-package-pool](../protocols/key-package-pool.md)).

**Build:** a device-state census on current builds first (the load-time `key package census` line on the bench phones: one-time against last-resort, grouped by mint instant). "Drop what the server no longer lists" and a claim ledger are refuted (the prune's signal is expiry plus the two provable sets, the server's `DELETE ... RETURNING` and a pool never sent; a ledger reclaims nothing past the 84-day expiry): [key-package-pool](../protocols/key-package-pool.md#shrinking-the-pile-by-what-the-server-no-longer-lists-is-refuted-a-claim-ledger-adds-nothing-and-a-device-join-at-the-limit-mints-nothing-2026-12-20). If the pile still grows, the fix is on the mint and publish side; the sealed bundle segment and a shorter Welcome TTL are an [open question](../open-questions.md#decision-owed---should-the-keypackage-pile-leave-the-blob-every-checkpoint-rewrites), not work.

### P2 - a re-admitted device calls its own exclusion window a loss, and reconciles for it (2026-08-26, widened 2026-08-30)

**BUILT 2026-12-07; read 2026-12-23 on dev `1.12.3-alpha.2`** ([campaign page, section 7](../cross-client-campaign-1-4-1.md#7-readings-taken-on-dev-after-the-campaign-1123-alpha2-2026-12-23)). Design: [the entitlement floor](../protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07): a `past-epoch-application` frame is no loss only if the server queued it inside one of the device's own `withheld` windows, and those windows are left out of both state keys and stated on the `history_state` frame. **GRP-8 PASSED** (no reconciliation raised for the exclusion window, the answerer filtered `withheld 1`, the next exchange read `same state`). **HEAL-REVOKE-5 FAILED: a fresh device after a revocation wipe still reconciles** (238 `still holds frames it cannot read` lines over 28 groups, no `predate this device's entitlement` excusal, and the row never settles); the defect is the entry `fresh-device-reconciles-for-unentitled-frames.md` (built 2026-12-24: the history routes drop frames sealed before the reader's own device admission; the dev re-run is owed). Delete this entry when that one passes HEAL-REVOKE-5 on dev. Never read "no fingerprint repeats across runs" as "new messages".

Decided (user, 2026-10-14): a Remove holds, answering peers withhold every member's window
([history-reconciliation](../protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)); the withholding runs on the ANSWERING device, complete since `minClientVersion` reached `1.2.9` (2026-10-29, [floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)). Known abuse, accepted with the decision: a member can remove and re-add someone to open an artificial window, making that span unrestorable to every new device while the person stays. Measurements: [campaign-measured-defects](../protocols/campaign-measured-defects.md#a-re-admitted-device-calls-its-own-exclusion-window-a-loss-2026-08-26), [open-questions](../open-questions.md#is-a-remove-meant-to-be-durable-against-a-later-re-add).

### P2 - Community key groups: no periodic leaf refresh and no revoked-device removal yet (2026-10-22, re-decided 2026-10-23)

Conversations refresh their leaves and drop revoked devices ([mls-protocol](../protocols/mls-protocol.md#the-periodic-leaf-refresh)); two halves are deferred for key groups.

- **The refresh (not built).** Seeds rotate on departures only (`graineOutboundVerdict`), so a refresh would not mint a seed, but it moves the epoch: every sender's next send REDISTRIBUTES its seed (one frame per sender per refresh), and a redistributed session takes the reused caps (50 messages, 24 h FROM ITS MINT). Owed before turning it on: a redistribution that does not tighten the caps for a refresh-only epoch move (or caps counted from the redistribution), and the rotation rate re-measured with it. Target: one refresh per active device per week.
- **The revoked device's leaf (BUILT, shipped since `v1.5.1`).** The roster pass asks `POST mls/groups/:groupId/revoked-leaves` and removes the revoked devices' leaves, staged on the published branch ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)). Owed: the dev row that revokes a device of a community member and reads the key group's tree afterwards (the 400 fix of 2026-10-28 is owed its re-run). It runs on every community load; the revoking device itself triggers no pass. Scope is the binding (a key group's device rows); `dm_revoked_device_groups` (chat-delivery migration 041) widens it, built as its own draft PR, reaching production only with the user's yes at a stable.

### P2 - what the key-package claim fix left: the sweep claims before reading the tree, and the empty-pool WARN fires once per serve

Background: [key-package-pool](../protocols/key-package-pool.md#a-read-is-not-a-claim---the-empty-pool-storm-of-2026-11-06) (#3060, the list `?peek=1`, #3799 claim-last). What is left:

- **Owed: one production read of the `[KP] one-time pool EMPTY` rate a week after the stable that carries the list peek** (read-only `docker logs` of chat-delivery-service). Older clients keep claiming on roster reads until they update; a rate that stays high with the population upgraded names an adder (the line names the device).
- **The WARN fires once per serve** (176 lines for one device in one night). Report it once per device per empty episode, plus an hourly count against the devices served; the refill on the low signal is closed (`WebMlsService.keyPackageRound.test.ts`), so the line is the only witness until then and stays as is.
- **P3 - `awaitOwnKeyPackagePublished` peeks once per group** (about 131 requests per connection measured). Remember `published` until the next key-package round settles and peek again only then.

### P3 - A device id is held by one account, checked before the insert and not by an index (2026-10-22)

Registration refuses a device id another account holds (`device_id_taken`) by a read before its write; `key_package` is unique on the pair only (`key-package.entity.ts`, still true on main), so two concurrent registrations of one id by two accounts could both pass. Production held 0 shared ids on 2026-10-22 and a client mints its id per account. **Build:** a unique index on `key_package."deviceId"`, its own migration; before it, re-read the shared-id count on production (a unique index fails to build on one duplicate).

### P3 - A fresh device's own KeyPackage read answers 404, and every browser prints it red (DEV-1, `1.4.1-alpha.3`, 2026-10-25)

**Wrong:** `awaitOwnKeyPackagePublished` (`BaseMlsService.ts`) reads `fetchDeviceKeyPackage(self)` before an external join; on a device that has not published yet the delivery service answers a typed 404. The client reads it as "absent" correctly, but the browser prints `Failed to load resource: ... 404` at `error` level on EVERY fresh device (also seen on DEV-6, the second minted device), which no needle may forgive. Still true on main: no own-publication read exists.

**Build:** a read of one's OWN publication answering `200 {held:false}`, not a new status on the shared route (it also serves a peer's package to `processPendingInvitations`, whose typed 404 in `deviceKeyPackage.ts` must not change); old clients that read the 404 get a [legacy-compatibility](../legacy-compatibility.md) row with its removal date. Until then the DEV rows stay `PASS-DIRTY` on this line.

### P3 - Nothing on screen says a community's keys are pending on this device (review of #4086, 2026-11-25)

A key-group frame whose handler keeps failing is kept in the MLS state and holds every later frame of its group in server order ([mls-desync-prevention section 11](../protocols/mls-desync-prevention.md#11-client---a-key-group-frame-is-kept-until-its-handler-succeeds-2026-11-25)); the member reads that community late, or not at all, and the only trace is the log (`handler refused a frame`, the `keeps unhandled` fragment). **Build:** a quiet per-community signal through Paraglide ("des cles sont en attente sur cet appareil"), read from `describeKeptFrames` / `keptFramesOfGroup` (`keptKeyGroupFrames.ts`; no Svelte consumer yet) as an event when a kept frame is noted or forgotten, never a poll. Needs a reactive surface from the MLS layer to the community header, which nothing provides.

### P3 - re-registering the PIN verifier: two readings are left (2026-09-04)

Built (2026-12-13) and decided ([auth](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02); a device LOCKED during a "forgot PIN" reset is not rescued, owner 2026-12-13). Nothing buildable is left:

- (a) a vault login (web) writes no sealing-salt record; this closes as users PIN-unlock (wiki note);
- (b) the production count of members in that state, a read-only table query for the lead.

### P3 - The device notices trust the server's word on a key's age (review of #2791, 2026-10-31)

Not built; two edges of one mechanism (`isNewToItsOwner`, `KeyFirstSight`, [mls-protocol](../protocols/mls-protocol.md)).

- **A lying server suppresses the in-app notices.** A false old date, or an undated key, reads as old, so neither "X a ajouté un appareil" nor the in-app owner alert is written (only the Android native owner alert holds). **Build:** persist the own-account key fingerprints `preclaimOldOwnDevices` sees at this device's registration and alert on any later own key outside that snapshot whatever its age. Contact lines have no client-side proof: accepted.
- **An erased account's leftover leaf reads as `unknown`, hence new.** Erasure deletes the key history (`DeviceSignatureKey`, `internal.controller.ts`), so a fresh install meeting such a leaf before it is collected writes a false "X a ajouté un appareil", and the 7-day window does not bound an `unknown`.

### P3 - The key-group seat lock: what it does not yet carry (2026-10-22)

Built: one per-group advisory lock for every seat-creating write and every eviction; a seat claim is `dm_groups."seatGeneration"` (chat-delivery migration 036; an overtaken claim is a retryable 409 `SEAT_CLAIM_OVERTAKEN`); every key-group departure records its outcome in `distribution_departures` (social migration 108), drained hourly ([channel-encryption](../protocols/channel-encryption.md#wp-21-and-the-gate-it-had-nowhere-to-live)); both races run against PostgreSQL in CI (`distribution-departure.integration.spec.ts`, `seat-lock.integration.spec.ts`).

**Owed (production and dev log reads, no owner hand):** (1) counts, expected near 0, of `[KEY_DISTRIBUTION] second eviction FAILED`, `departure ABANDONED`, `abandoned departure NOT settled`, `first eviction named NO departure`, `DEPARTURE_SUPERSEDED`, `route NOT written`, `ROUTE_NOT_RESTORED`, `SEAT_GONE_NOT_QUEUED`, `REJECT seat_claim_overtaken` (by `seat=committer|admit`, and how many in an ordinary conversation), `reason=no_key_package` (`ADMIT_REFUSED`, `REFUSED`, `REJECT committer_not_member`), the `[INTERNAL_DELETE] ... route(s) no seat stands behind` line and `[SEAT_DRAIN]` outcomes; (2) the latency of a key group's commit with admits (questions asked in parallel, one round trip) on dev.

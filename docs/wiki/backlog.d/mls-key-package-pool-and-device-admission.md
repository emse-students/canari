## P2 - Encrypted groups: the pile of spare keys that only grows, and community key refresh

target: 1.12.6

### P2 - the KeyPackage pile in the MLS state only grows: 467 bundles, 1.1 MB, rewritten by every checkpoint (owner web log `1.8.3`)

**Wrong:** the web device's state held `KeyPackage 467x1105348B` beside 174 groups (owner log `1.8.3`, 2026-11-28), and every checkpoint rewrites all of it. A bundle is deleted only when claimed or expired; unclaimed bundles already handed out are reclaimed only by the 84-day expiry ([key-package-pool](../protocols/key-package-pool.md)).

**Blocked: a reading (the lead, on the first alpha carrying this).** Built: a consumed bundle's deletion always reaches the saved state, the load line states the key package count, and a pool the server refused before storing it is forgotten (2027-01-02) ([key-package-pool](../protocols/key-package-pool.md#a-consumed-bundle-reaches-the-saved-state-and-the-pile-is-now-a-number-2026-12-26)). Mi 9T `1.12.3`: under about 79 bundles. **Left:** read the exact `N key packages` of the load line on the first alpha carrying it, web and Mi 9T; if the pile still grows, the fix is on the mint and publish side. "Drop what the server no longer lists" and a claim ledger stay refuted, so no count bound is safe; the sealed bundle segment and a shorter Welcome TTL are an [open question](../open-questions.md#decision-owed---should-the-keypackage-pile-leave-the-blob-every-checkpoint-rewrites), not work.

### P2 - Old-format key packages: the server can stop serving them (switch built 2027-01-01, off)

**Left (the lead), owner decision 2027-01-02** ("count, then dev, then production"): take the read-only count, set the switch on dev and read it on the Mi 9T, then set it on production, with the figures before and after. Known cost: until a device reconnects, the switch makes it unreachable ([open question, answered](../open-questions.md#decision-owed---retire-the-old-key-packages-server-side-parked-2027-01-01-the-lead-did-not-flip)). `KEY_PACKAGE_KIND_FILTER=1` stops serving packages lacking the conversation-kind type; no row is deleted ([kind filter](../protocols/key-package-pool-kind-filter.md)).

**Before and after (the lead, read-only on production):** `BEGIN TRANSACTION READ ONLY; \i tools/read-only-sql/key-package-kind-served.sql; ROLLBACK;`. Read the `old` / `new` counts per table and the `device` lines: `old_only` is a LOWER BOUND of the devices the switch drops from DM and group creation, and `kept_by_one_time_only` ones drop as their pools drain. Last count (2026-12-30): one-time 52993 of 54319 old, fallback 969 of 1071.

### P2 - Community key groups: no periodic leaf refresh and no revoked-device removal yet (2026-10-22, re-decided 2026-10-23)

Conversations refresh their leaves and drop revoked devices ([mls-protocol](../protocols/mls-protocol.md#the-periodic-leaf-refresh)); two halves are deferred for key groups.

- **The refresh (not built; BLOCKED on a design question for the owner, see the report of 2026-12-29: whether a refresh-only epoch move may leave the redistributed session its caps counted from the mint, or counts them from the redistribution - it changes how long a community key lives, principle 1).** Seeds rotate on departures only (`graineOutboundVerdict`), so a refresh would not mint a seed, but it moves the epoch: every sender's next send REDISTRIBUTES its seed (one frame per sender per refresh), and a redistributed session takes the reused caps (50 messages, 24 h FROM ITS MINT). Owed before turning it on: a redistribution that does not tighten the caps for a refresh-only epoch move (or caps counted from the redistribution), and the rotation rate re-measured with it. Target: one refresh per active device per week. **Question for the owner, recommended:** a run of commits that only refreshed leaves (no leaf added or removed) keeps the ordinary caps (100 messages, 7 days, both from the mint), so a refresh never changes how long a key lives; the tighter reused caps stay for a device added since. It needs the departure tracker to tell the two apart.
- **The revoked device's leaf (BUILT, shipped since `v1.5.1`).** The roster pass asks `POST mls/groups/:groupId/revoked-leaves` and removes the revoked devices' leaves, staged on the published branch ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)). Owed: the dev row that revokes a device of a community member and reads the key group's tree afterwards (the 400 fix of 2026-10-28 is owed its re-run). It runs on every community load; the revoking device itself triggers no pass. Scope is the binding (a key group's device rows); `dm_revoked_device_groups` (chat-delivery migration 041) widens it, shipped (#2640; the migration carries no hold marker).

### P2 - what the key-package claim fix left: the sweep claims before reading the tree, and the empty-pool WARN fires once per serve

Background: [key-package-pool](../protocols/key-package-pool.md#a-read-is-not-a-claim---the-empty-pool-storm-of-2026-11-06) (#3060, the list `?peek=1`, #3799 claim-last). What is left:

- **Blocked: a reading.** Owed: one production read of the `[KP] one-time pool EMPTY` rate a week after the stable that carries the list peek** (read-only `docker logs` of chat-delivery-service). Older clients keep claiming on roster reads until they update; a rate that stays high with the population upgraded names an adder (the line names the device).
- **The WARN is said once per empty episode, then at each power of ten (built 2026-12-27)**, see [key-package-pool](../protocols/key-package-pool-empty-warn.md). Left of it: the production read above, which says whether the rate fell.

### P3 - A device id is held by one account, checked before the insert and not by an index (2026-10-22)

**Blocked: the production shared-id count (a read-only query by the lead). A unique index fails to build on ONE duplicate, so the held migration is written only once the count reads 0.**

Registration refuses a device id another account holds (`device_id_taken`) by a read before its write; `key_package` is unique on the pair only (`key-package.entity.ts`, still true on main), so two concurrent registrations of one id by two accounts could both pass. Production held 0 shared ids on 2026-10-22 and a client mints its id per account. **Build:** a unique index on `key_package."deviceId"`, its own migration; before it, re-read the shared-id count on production (a unique index fails to build on one duplicate). The count is `tools/read-only-sql/shared-device-ids.sql`.

### P3 - A fresh device's own KeyPackage read answers 404, and every browser prints it red (DEV-1, `1.4.1-alpha.3`, 2026-10-25)

**Blocked: a dev reading. `awaitOwnKeyPackagePublished` skips the read for an id minted in this process and now remembers a `published` answer per settled round (2026-12-29), so the red 404 may already be gone: re-read DEV-1 on the next alpha; the own-publication route below is built only if the 404 still prints.**

**Wrong:** `awaitOwnKeyPackagePublished` (`BaseMlsService.ts`) reads `fetchDeviceKeyPackage(self)` before an external join; on a device that has not published yet the delivery service answers a typed 404. The client reads it as "absent" correctly, but the browser prints `Failed to load resource: ... 404` at `error` level on EVERY fresh device (also seen on DEV-6, the second minted device), which no needle may forgive. The own-publication route is still not built (a minted id skips the read, and a `published` answer is remembered per settled round since #5521).

**Build:** a read of one's OWN publication answering `200 {held:false}`, not a new status on the shared route (it also serves a peer's package to `processPendingInvitations`, whose typed 404 in `deviceKeyPackage.ts` must not change); old clients that read the 404 get a [legacy-compatibility](../legacy-compatibility.md) row with its removal date. Until then the DEV rows stay `PASS-DIRTY` on this line.

### P3 - Nothing on screen says a community's keys are pending on this device (review of #4086, 2026-11-25)

**Blocked: a design question for the owner. Which surface carries it (a header chip, a line in the conversation list), and does a quiet notice for a transient state respect principle 3? Recommended: a one-line note in the community header, shown only after a frame has stayed kept across two reconnections.**

A key-group frame whose handler keeps failing is kept in the MLS state and holds every later frame of its group in server order ([mls-desync-prevention section 11](../protocols/mls-desync-prevention.md#11-client---a-key-group-frame-is-kept-until-its-handler-succeeds-2026-11-25)); the member reads that community late, or not at all, and the only trace is the log (`handler refused a frame`, the `keeps unhandled` fragment). **Build:** a quiet per-community signal through Paraglide ("des cles sont en attente sur cet appareil"), read from `describeKeptFrames` / `keptFramesOfGroup` (`keptKeyGroupFrames.ts`; no Svelte consumer yet) as an event when a kept frame is noted or forgotten, never a poll. Needs a reactive surface from the MLS layer to the community header, which nothing provides.

### P3 - re-registering the PIN verifier: two readings are left (2026-09-04)

Built (2026-12-13) and decided ([auth](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02); a device LOCKED during a "forgot PIN" reset is not rescued, owner 2026-12-13). Nothing buildable is left:

- (a) a vault login (web) writes no sealing-salt record; this closes as users PIN-unlock (wiki note);
- (b) the production count of members in that state, a read-only table query for the lead.

### P3 - The device notices trust the server's word on a key's age (review of #2791, 2026-10-31)

**Blocked: a design question for the owner. Persisting the own-account key snapshot at registration is a new durable record that a reinstall loses. Recommended: build it, and read a reinstall as the unknown case it already is.**

Not built; two edges of one mechanism (`isNewToItsOwner`, `KeyFirstSight`, [mls-protocol](../protocols/mls-protocol.md)).

- **A lying server suppresses the in-app notices.** A false old date, or an undated key, reads as old, so neither "X a ajouté un appareil" nor the in-app owner alert is written (only the Android native owner alert holds). **Build:** persist the own-account key fingerprints `preclaimOldOwnDevices` sees at this device's registration and alert on any later own key outside that snapshot whatever its age. Contact lines have no client-side proof: accepted.
- **An erased account's leftover leaf reads as `unknown`, hence new.** Erasure deletes the key history (`DeviceSignatureKey`, `internal.controller.ts`), so a fresh install meeting such a leaf before it is collected writes a false "X a ajouté un appareil", and the 7-day window does not bound an `unknown`.

### P3 - The key-group seat lock: what it does not yet carry (2026-10-22)

Built: one per-group advisory lock for every seat-creating write and every eviction; a seat claim is `dm_groups."seatGeneration"` (chat-delivery migration 036; an overtaken claim is a retryable 409 `SEAT_CLAIM_OVERTAKEN`); every key-group departure records its outcome in `distribution_departures` (social migration 108), drained hourly ([channel-encryption](../protocols/channel-encryption.md#wp-21-and-the-gate-it-had-nowhere-to-live)); both races run against PostgreSQL in CI (`distribution-departure.integration.spec.ts`, `seat-lock.integration.spec.ts`).

**Owed (production and dev log reads, no owner hand):** (1) counts, expected near 0, of `[KEY_DISTRIBUTION] second eviction FAILED`, `departure ABANDONED`, `abandoned departure NOT settled`, `first eviction named NO departure`, `DEPARTURE_SUPERSEDED`, `route NOT written`, `ROUTE_NOT_RESTORED`, `SEAT_GONE_NOT_QUEUED`, `REJECT seat_claim_overtaken` (by `seat=committer|admit`, and how many in an ordinary conversation), `reason=no_key_package` (`ADMIT_REFUSED`, `REFUSED`, `REJECT committer_not_member`), the `[INTERNAL_DELETE] ... route(s) no seat stands behind` line and `[SEAT_DRAIN]` outcomes; (2) the latency of a key group's commit with admits (questions asked in parallel, one round trip) on dev.

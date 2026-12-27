# VSS referents on a PC - the tests and the slices

**Split from [vss-referent-pc](vss-referent-pc.md) (2026-12-23), which keeps the design.** Design; **slices 0 to 3 and 5 are built (2026-12-23 and 2026-12-24)**; slice 4 (the gesture and the web opening) is not. Slice 2's gate also owes a bench reading, below.

## The tests that would prove it

1. **Core vector**: a card with `s` produces the same type 12 bytes on phone and PC;
   `referent::device_keys` from one secret gives the same ids on web and native.
2. **Anchor**: a chain whose head the mailbox did not carry keeps nothing (`not-anchored`); a message sealed
   under another `s`, altered, or with another AAD (account, device) is refused; a chain that does not admit
   the PC's own id is refused. Mutation: drop the AEAD check or the admission check, the test fails.
3. **Wrap at rest** (virtual authenticator with PRF): the IndexedDB blob cannot be opened without the
   assertion; a second authenticator opens nothing; without PRF the space refuses with the sentence; the
   backup flags are read and kept.
4. **Close**: route leave, `pagehide` and a hidden tab each drop and zero the secret (a probe reads it as
   unreadable); no timer is involved.
5. **A web device signs nothing in the chain**: the test enumerates EVERY chain entry type (genesis, 2 to 12)
   and asserts each is void when signed by a `web` device and leaves the chain as it was; a type 4 or
   `add-referent` or `genesis` or strong `add-device` carrying a `web` card is void. **Mutation: remove the
   rule (or add one type to an allowlist) and the test fails.** Dossier-level steps from a PC are accepted
   (their own test). The first draft's test asserted the hazard and is gone.
6. **The phone refuses**: a `pccard` whose platform is not `web`, a `pccard` of another account, a plain card
   in this gesture, and a `pccard` on the colleague screen.
7. **The notice**: a type 12 admission yields "X a ajouté un ordinateur" on the referent's other devices and on
   every colleague's phone, read from the chain, AND is pushed through the existing referent push
   (`social_quiet_activity`, neutral words, [vss-referents-space](../vss-referents-space.md#notifications))
   so it does not wait for the space to be opened.
8. **Mailbox**: only the PC's own account may post; the read is idempotent until ack or expiry; the account column is deleted with the row, on ack or expiry;
   no access line.
9. **Old cores**: what a released core does with a type it does not know is `UpdateRequired` before any state
   changes. Tested today by a PROXY (`web_tests.rs`, `a_core_that_does_not_know_a_type_stops_at_it_and_keeps_nothing`):
   the current core fed unknown types (0, 13, 14, 255) keeps nothing. **What remains**: run the same chain holding a
   type 12 against the real core of v1.12.2 (a frozen vector of the released tag), before the web opens.
   Closed, scheme-local.
10. **Real hardware (the lead takes it on the bench)**: Windows Hello with Chrome offers PRF; Touch ID with
    Safari; the bench phone scans.

## Slices, each a PR with its gate

0. **BUILT 2026-12-23, `1.12.3`.** **Type 12 and the void rules** (phones only): the entry type, the void list, the label "Ordinateur", the
   notice and its push. Gates: tests 5 and 7, and the proxy of 9 (`vss::web_tests`, `vss-web-device.spec.ts`, `wording.test.ts`). **Nothing can exist in a chain yet**; the web opens only once
   this slice's stable has served dev and both stores.
1. **Core on the web** (`1.12.3`): the WASM core exposes the referent functions to the browser build, plus the shared
   vector. Gate: test 1.
2. **BUILT 2026-12-24, `1.12.3`; the bench reading is dropped under the 2026-12-07 rule (the person at the PC, or a Mac, is needed).** **PC key store**: the PRF wrap and open, the zeroing, the closing event, the refusal sentence, the backup
   flags. Gates: tests 3 and 4. **The bench check that Windows Hello with Chrome offers PRF gates slice 4, not this
   slice** (lead, 2026-12-24, reversible): slice 2 is unreachable code with a typed no-PRF refusal and no fallback, so it
   merges first ([the entry](../backlog.d/p2-vss-referents-on-a-pc-opening.md)).
3. **Pairing mailbox**: one migration (an expiring table, classified with
   `infrastructure/local/migration-class.mjs --write`) and the routes. Gates: test 8 (the e2e round trip moves to slice 4).
4. **The gesture and the web opening** (`1.12.4`): the PC QR screen (passkey first), the re-pairing that removes the old device first and its (i), the phone scan and its
   confirmation, the notice, the anchor from the mailbox; `/vss/referents` opens on the web. **In the same
   slice**, the text that changes: the phone-only sentences of [vss-dossiers](vss-dossiers.md) (Keys),
   [vss-referents-space](../vss-referents-space.md) (intro and "the door"), the "WEB version" bullet and the
   promise in [vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not), and the in-app privacy
   text. Gates: tests 2 and 6, the e2e round trip browser to phone through the mailbox, and a dev reading with a browser and the bench phone. Refused until slice 0's stable has served dev and both stores.
5. **BUILT 2026-12-24, `1.12.3`.** **The nudge**: the single-phone line and its (i) on the team page (`singlePhoneNudge` in `referent/wording.ts`: exactly one non-`web` device of the viewer's own account; a PC is never a spare). Gate: a component test (`page.fingerprint.svelte.test.ts`) and the unit test of the rule (`wording.test.ts`; mutation: count the PC as a device and the PC case fails). The wording is the recommended one (lead, 2026-12-24, reversible): "Vous n'avez qu'un seul téléphone dans cette équipe." and, behind the (i), "Si vous le perdez, un collègue devra vous ajouter de nouveau..."; it shows to every single-phone referent, root included, and hides at the second phone or tablet.

## Slice 1 built (2026-12-23)

**Built: `VssDevice` in the browser WASM build** (`frontend/mls-wasm/src/vss.rs`): `from_secret` (32 bytes by value, any other
length is `Malformed`; the Rust-owned copy is zeroed once the keys are derived, the caller zero-fills its own array; the
derived keys are zeroed on free; a moved `VssKeys` may leave a transient copy, said in the Rustdoc), `id`, `hpke_public`,
`card(dispositif, account)` with the platform fixed to `PLATFORM_WEB` (3, reserved in `chain.rs`) inside the WASM. It calls
`referent::device_keys` and `referent::card_bytes` of `mls-core`, the functions the phone apps run, so
there is one derivation and no second copy. **Unreachable from the web UI**: nothing under `src/` imports it except its
test; the route is slice 4.

**Test 1, as far as slice 1 can hold it**: ONE frozen file, `frontend/mls-core/tests/fixtures/vss-referent-device.json`
(secret, dispositif, account, platform, id, sealing key, card bytes), read by the native test
(`vss::referent_tests::one_device_secret_gives_the_frozen_ids_and_card_on_every_build`) and the web test
(`src/lib/vss/vssDevice.wasm.test.ts`, against the BUILT wasm). **Mutation proof**: changing `DEVICE_SALT` to `...-v2`
fails both (the ids differ). **Not yet covered**: the "type 12 bytes" clause waits for slice 0, which adds the entry type
and uses the platform byte; the vector's platform is `PLATFORM_WEB`, which slice 0 reuses, and the vector gains the type 12 entry
in the PR that lands the second of the two slices.

**Bundle**: `mls_wasm_bg.wasm` 2,895,017 (main) -> 2,883,000 bytes (-12,017), gzip 1,031,922 -> 1,029,593 (-2,329), re-measured after the review fixes (the first draft was +5,349 / +2,046; the by-value secret and the fixed platform removed code, and wasm-opt moves a few KB run to run), so the export costs nothing measurable.

## Slice 2 built (2026-12-24): the PC key store

**Nothing calls it yet** (slice 4 opens the route); the browser code is reachable only from its tests, like slice 1.

- **The core does every secret operation** (`mls-core/src/vss/pcstore.rs`, wrapped for the browser as `VssPcKey` in
  `mls-wasm/src/vss.rs`): `PcKey::create` draws the 32-byte device secret and wraps it, `open` unwraps a stored blob, `keys` derives
  the device (`referent::device_keys`, the phones' own derivation), `close` zeroes the secret in place and every later
  call is refused (`closed`/`locked`). JavaScript holds only the PRF output it passes in (zero-filled by the caller, and
  by the core on its own copy), the blob it stores, and a derived `VssDevice` for the length of one `withDevice` call.
- **The wrap**: wrapping key = HKDF-SHA-256(ikm = the 32-byte PRF output, salt = `canari-vss-web-v1`, info = `wrap`);
  AES-256-GCM, 96-bit random nonce; blob = `01 || nonce || ciphertext || tag` (61 bytes, no other length parses); AAD =
  `lp("canari-vss-web-wrap-v1") || 01 || lp(credential id) || lp(account)`. **The credential id and the account are bound**, so a blob moved under
  another passkey's record does not open; a wrong PRF output (a second authenticator), a changed byte or a wrong id are
  ONE answer, `refused`, which the screen words as "this fingerprint does not open this computer". The PRF salt the
  browser passes to the authenticator is the core's own constant, read through `vss_pc_prf_salt()`: one copy.
- **The browser side** (`frontend/src/lib/vss/referent/`): `pcPasskey.ts` (WebAuthn: create with `userVerification: required`
  and the PRF extension, a second assertion when the creation computed no output, the BE and BS flags read from the
  authenticator data), `pcSpace.ts` (the IndexedDB record `CanariDBVssPc_<account>`, deleted with the account by
  `accountIndexedDbNames`; `createPcSpace`, `openPcSpace`, `PcSpace`). A failure is classified at the throw as a typed
  `VssError`: `pc-no-prf` (no WebAuthn, no PRF, `NotSupportedError`), `pc-cancelled` (`NotAllowedError`, `AbortError`),
  `pc-no-key`, `pc-wrong-passkey`; the refusal sentence is `vss_pc_no_prf`, the design's, verbatim.
- **Close**: ONE deterministic event, never a timer. `PcSpace.close()` (the route's teardown calls it), `pagehide`, and
  `visibilitychange` to `hidden`. Close drops the listeners, zeroes the secret and frees the core's handle. A test advances
  a day of fake time and the space is still readable; it closes only on the three events.
- **Kept beside the blob, not shown yet**: `backupEligible` and `backupState` (null when the browser does not expose the
  authenticator data: "unknown", never "not synced"). The sentence "Votre empreinte est synchronisee..." is slice 4's UI.
- **What was decided on the way (reversible)**: a device already held is NEVER replaced by `createPcSpace` (it refuses);
  re-pairing deletes it first (`forgetPcDevice`), which is also the design's re-pairing order. The blob stays across a
  sign-out (it is noise without the authenticator and keeps the device identity), and goes with a deleted account.
  The wrapped pairing secret `s` of slice 4 reuses the same wrapping key (one assertion at the entry), with its own context
  string in the AAD and a fresh nonce; it is not built here. The PRF input is per purpose, `canari-vss-web-v1/wrap`.
- **Tests**: native `vss::pcstore::tests` (round trip, second authenticator, wrong id, every byte altered, nonce freshness,
  the layout rebuilt by hand from this page, the zeroing); `src/lib/vss/referent/pcSpace.test.ts` against the BUILT core,
  a real IndexedDB (`fake-indexeddb`) and a fake WebAuthn whose PRF is a per-credential HMAC (tests 3 and 4: no PRF,
  second authenticator, moved or altered blob, flags, one record per account, the three closing events, a probe that
  reads the closed space as unreadable). **Mutations that fail them**: drop the credential id from the AAD, skip the
  zeroing in `close`, drop the `visibilitychange` listener.
- **Hardening from the review**: creation `add`s the record (two racing creations: the loser is `pc-already-held`, and
  leaves one unused passkey in the authenticator's list, named for the account; slice 4 may call `signalUnknownCredential`
  where supported). Both the creation and each assertion must carry the user-verified flag and name the pinned credential;
  the passkey is named with the account so two accounts of one PC differ; the backup state is refreshed at each assertion.
  A space opened in an already hidden tab closes at once. **Slice 4's `onClosed` must drop every decrypted view and store**
  (a page restored from the back-forward cache must show no dossier), since close only zeroes the core's secret.
  **"Created, then closed at once" (a hidden tab) is a NORMAL path for slice 4**: the device exists and its entry may be signed,
  the space is simply closed and opens with the next assertion. **Once slice 4 ships, any change to the AAD, the PRF
  input or the HKDF parameters needs a new label**, since every stored blob was wrapped under them.
- **OWED, THE LEAD'S BENCH, gating slice 4**: Windows Hello with Chrome offers PRF (and says whether the passkey is synced),
  Touch ID with Safari offers it too. The fake authenticator proves the logic around the extension, never that a real
  authenticator answers it.

## Slice 3, built (2026-12-23): the pairing mailbox

Server only, in social-service, behind `VssEnabledGuard`, then `NginxAuthGuard`, then `UserResourceThrottlerGuard`.
**No screen calls it yet** (slice 4 does): the routes are declared `built-ahead` in the route-callers gate, which reads
[the backlog entry](../backlog.d/p2-vss-referents-on-a-pc-opening.md) of slice 4 and fails when it is deleted at ship.

- **Tables** (migration 245, additive, rollback lines, classified with `migration-class.mjs --write`):
  `vss_pairing_owners` (`address`, 32 bytes derived from `s`; `userId`; `expiresAt`, truncated to the minute) and
  `vss_pairing_messages` (`address` referencing the owner with ON DELETE CASCADE, `seq` 0 to 3, `body` 1 to 256
  bytes, the real one is 64). It adds nothing the chain does not already tell. `vss_pairing_owners.userId` is classified
  `delete` in `account-erasure.ts`, its real statement is run by the integration test, and the messages follow by cascade.
- **Routes** (under `/api/vss/`, whose nginx location writes no access line, asserted by a test), all 204 but the read:
  `POST /vss/pairing/:address/claim`, `POST /vss/pairing/:address`, `GET /vss/pairing/:address`
  (`{ messages: [base64] }`), `POST /vss/pairing/:address/ack`. A malformed address is a 404 before any query.
- **Who** (the design's rule, "a post is accepted only from the PC's own account"): THE PC CLAIMS THE ADDRESS before it
  draws the QR, signed in; the phone and the PC are the same account. Ownership is never "whoever posted first": the QR
  carries `s`, so an onlooker would take the address and leave a device that could never be anchored. After the claim
  only that account posts, reads or acknowledges: another account's claim is 409 `pairing-taken` (also when two claim in
  the same instant: the loser of the unique index), its post is 403 `not-your-mailbox`, a post to an unclaimed or
  expired address is 404 `not-claimed`, its read is `none` and its acknowledgement removes nothing. The codes do tell claimed from not claimed; harmless, since the address is 256 bits only the QR reveals.
- **Expiry is an answer, not a client clock**: a read says `live` (messages so far, none yet is live and empty), `expired` (the account's own, not yet swept) or `none`; a claim that replaced the same account's expired pairing says `replaced-expired` (the PC's anchor may be lost); another account's claim of an expired address is 409 `pairing-taken` until the sweep removed it. Slice 4's rules (discard `s` on expiry or 409; the phone claims before it signs and aborts on 409) are in the design.
- **Expiry is durable state, not a timer**: a pairing ends at its owner row's `expiresAt` (about ten minutes after the
  claim, database clock), every read filters on it, so an expired pairing is refused with no sweep having run. The daily
  sweep (04:25) and every claim of the same address only reclaim room; nothing depends on them.
- **Bounds**: 4 messages of at most 256 bytes per address (the same bytes again are kept once, so a retry that resends the
  IDENTICAL ciphertext is harmless; a different head needs a fresh nonce, see the design), 5 open pairings per account
  (409 `too-many-pairings`; the codes are the answer, the throttler's 429 is only the throttler's), a throttle per account
  of 10 writes and 60 reads a minute. **The PC polls every 3 seconds, 20 reads a minute**, a third of the budget, until it
  holds a message.
- **Test 8** is `vss-pairing.integration.spec.ts` (a real PostgreSQL) and `vss-pairing.spec.ts`. Mutations that fail it:
  drop the expiry filter of the read, make the read ignore the account, skip the owner check of a post, make the
  acknowledgement keep the rows.
- **The second gate of the plan, the e2e round trip, MOVES TO SLICE 4**: slice 3 holds a service-level round trip (the PC
  claims, the phone posts, the PC reads twice, acknowledges, finds nothing) against a real Postgres; the round trip
  between a browser and a phone needs the screens, so it is slice 4's gate.

## Slice 0: lifetime caps: phones and PCs count apart (lead, 2026-12-23, reversible)

The server's lifetime cap of 20 phones per account (`vss-room.ts`, `PHONES`) counts PHONES ONLY: a PC is no
phone and never spends that room. PCs have their own small lifetime cap, `PCS = 5` per account, the root
included (a PC is only ever self-added by type 12, so an exemption would protect nothing; each one come and gone
still costs every dossier entries). Refused with its own code, `pcs`. The Rust core enforces neither cap (room is
server policy); what both agree on is what counts as a phone and what as a PC, asserted through the `active` line
of the shared vectors. Raising or dropping the PC cap is a one-line change.

The shared vectors file also carries `const platform_web` (tying the byte across Rust, the server and the frontend), a genesis with a web card, and an `active root` line.

## Slice 4a built (2026-12-27): the pairing core

`mls-core/src/vss/pairing.rs`, label `canari-vss-pair-v1`, no screen and no route calls it yet. `address(s)` and the AES-256-GCM key are the HKDF derivations of the design; `seal_anchor` / `open_anchor` carry `len(4) || head(32)` with a fresh nonce and the AAD `dispositif || PC id || lp(account)`; `accept_anchor` replays the PREFIX the head names and refuses a hash the served chain does not hold, a head beyond it, and a chain that does not admit the PC's id. `read_pc_offer` is the phone's refusal list: not the `canari-vss-pccard` prefix, a platform that is not `web`, another account, an unserved dispositif, a card whose device did not consent. Nothing of the card is returned for display. Tests: `vss::pairing_tests` (a frozen address, every byte of a message altered, other `s`, account, device, dispositif; mutations that fail them: drop the admission check, drop the account from the AAD).

**Still to build, in this order**: the WASM exports and the browser client of the mailbox (claim, poll every 3 s, ack, discard `s` on the design's four signals); the Tauri command and the phone's scan and one confirmation; the PC QR screen; a browser backend of `referentSession` (today `native.ts` is the Tauri commands, 1100 lines of Rust that the WASM does not yet mirror: chain view, dossier view, notes, writes), which is the largest part; the text changes; the e2e round trip. Gate before any of it opens on the web: the bench PRF reading ([entry](../backlog.d/p2-pc-reading-before-opening.md)).

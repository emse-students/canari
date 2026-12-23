# VSS referents on a PC - the tests and the slices

**Split from [vss-referent-pc](vss-referent-pc.md) (2026-12-23), which keeps the design.** Design; **slice 0 is
built (2026-12-23)**, nothing else is.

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
2. **PC key store**: the PRF wrap and open, the zeroing, the closing event, the refusal sentence, the backup
   flags. Gates: tests 3 and 4, and **the bench check that Windows Hello with Chrome offers PRF** before the
   slice merges.
3. **Pairing mailbox**: one migration (an expiring table, classified with
   `infrastructure/local/migration-class.mjs --write`) and the routes. Gates: test 8, an e2e round trip.
4. **The gesture and the web opening** (`1.12.4`): the PC QR screen (passkey first), the re-pairing that removes the old device first and its (i), the phone scan and its
   confirmation, the notice, the anchor from the mailbox; `/vss/referents` opens on the web. **In the same
   slice**, the text that changes: the phone-only sentences of [vss-dossiers](vss-dossiers.md) (Keys),
   [vss-referents-space](../vss-referents-space.md) (intro and "the door"), the "WEB version" bullet and the
   promise in [vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not), and the in-app privacy
   text. Gates: tests 2 and 6, and a dev reading with a browser and the bench phone. Refused until slice 0's stable has served dev and both stores.
5. **The nudge** (`1.12.4`): the single-phone (i) line on the team page. Gate: a component test.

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

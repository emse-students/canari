# VSS referents on a PC - the tests and the slices

**Split from [vss-referent-pc](vss-referent-pc.md) (2026-12-23), which keeps the design.** Design only,
nothing here is built except where a dated paragraph below says so.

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
9. **Old cores**: the frozen vector of a released core, fed a chain holding a type 12, returns
   `UpdateRequired` and keeps nothing (closed, scheme-local).
10. **Real hardware (the lead takes it on the bench)**: Windows Hello with Chrome offers PRF; Touch ID with
    Safari; the bench phone scans.

## Slices, each a PR with its gate

0. **Type 12 and the void rules** (phones only): the entry type, the void list, the label "Ordinateur", the
   notice and its push. Gates: tests 5, 7 and 9. **Nothing can exist in a chain yet**; the web opens only once
   this slice's stable has served dev and both stores.
1. **Core on the web**: the WASM core exposes the referent functions to the browser build, plus the shared
   vector. Gate: test 1.
2. **PC key store**: the PRF wrap and open, the zeroing, the closing event, the refusal sentence, the backup
   flags. Gates: tests 3 and 4, and **the bench check that Windows Hello with Chrome offers PRF** before the
   slice merges.
3. **Pairing mailbox**: one migration (an expiring table, classified with
   `infrastructure/local/migration-class.mjs --write`) and the routes. Gates: test 8, an e2e round trip.
4. **The gesture and the web opening**: the PC QR screen (passkey first), the re-pairing that removes the old device first and its (i), the phone scan and its
   confirmation, the notice, the anchor from the mailbox; `/vss/referents` opens on the web. **In the same
   slice**, the text that changes: the phone-only sentences of [vss-dossiers](vss-dossiers.md) (Keys),
   [vss-referents-space](../vss-referents-space.md) (intro and "the door"), the "WEB version" bullet and the
   promise in [vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not), and the in-app privacy
   text. Gates: tests 2 and 6, and a dev reading with a browser and the bench phone. Refused until slice 0's stable has served dev and both stores.
5. **The nudge**: the single-phone (i) line on the team page. Gate: a component test.

## Slice 3, built (2026-12-23): the pairing mailbox

Server only, in social-service, behind `VssEnabledGuard`, then `NginxAuthGuard`, then `UserResourceThrottlerGuard`.
**No screen calls it yet** (slice 4 does), so the routes are listed as built ahead of slice 4 for the route-callers gate.

- **Table** `vss_pairing_messages` (migration 244, additive, rollback line, classified with `migration-class.mjs --write`):
  `address` (32 bytes derived from `s`), `seq` (0 to 3), `userId`, `body` (1 to 256 bytes; the real one is 64) and
  `expiresAt`. It joins to no dispositif, dossier or device. `userId` is classified `delete` in
  `account-erasure.ts`; it also goes with its row on the acknowledgement and at expiry.
- **Routes** (under `/api/vss/`, whose nginx location writes no access line, asserted by a test):
  `POST /vss/pairing/:address` (204), `GET /vss/pairing/:address` (`{ messages: [base64] }`),
  `POST /vss/pairing/:address/ack` (204). A malformed address is a 404 before any query.
- **Who**: the account that left the first message of an address is its only poster and reader. The phone and the PC
  are both the referent's account, so "only the PC's own account may post" is held as "only the account that opened the
  address"; another account's post is a 404, its read is an empty list, its acknowledgement removes nothing.
- **Expiry is durable state, not a timer**: a row ends at its own `expiresAt` (10 minutes after its post, database
  clock), every read filters on it, so an expired row is refused with no sweep having run. The daily sweep (04:25) and
  every post to the same address only reclaim room; nothing depends on them.
- **Bounds**: 4 messages of at most 256 bytes per address (the same bytes again are kept once, so a lost answer can be
  retried), 5 open pairings per account (429), a throttle per account of 10 writes and 60 reads a minute (a waiting PC
  polls). The read is idempotent until the acknowledgement or the expiry.
- **Test 8** is `vss-pairing.integration.spec.ts` (a real PostgreSQL) and `vss-pairing.spec.ts`. Mutations that fail
  it: drop the expiry filter of the read, make the read ignore the account, skip the other-account check of a post,
  make the acknowledgement keep the rows.

## P2 - Recovery helpers on a computer: two passkey checks, then the pairing screens and web opening

target: 1.12.7

Slice 4 of [vss-referent-pc](../protocols/vss-referent-pc-slices.md), split from
the first entry, since deleted (built, 1.12.3) (owner, 2026-12-23: slices 0 to 3 ship in `1.12.3`, these stay
in `1.12.4`): the PC QR screen (passkey first), the phone scan and its confirmation, the anchor from the
mailbox, `/vss/referents` opening on the web with the phone-only sentences of the wiki and the privacy text
changed in the same slice. **Slice 4a (the pairing core of mls-core) is built, see the slices page; left: the web client of the mailbox, the phone scan, the PC screens and the browser backend of the space.** Slice 5 (the single-phone nudge) left this entry: it is built (1.12.3). **Refused until `1.12.3`'s stable,
which carries slice 0, has served dev and both stores.** Decisions:
[decision](../decisions/2026-12-23/vss-referents-on-a-pc.md).

**Built since (this entry's second pull request, 2026-12-31)**: the phone's two native commands
(`vss_referent_pc_offer`, `vss_referent_pc_anchor`) and the `add-own-web-device` request kind of the core, the phone's
orchestration (`phonePairing.ts`), the browser mailbox client (`pairingMailbox.ts`), the PC's coordinator
(`pcPairing.ts`, with its real wiring `pcPairingDeps.ts`) and the browser core's pairing exports. The four mailbox
routes have callers, so their `built-ahead` declarations are gone. Details: [slices page](../protocols/vss-referent-pc-slices.md#slice-4b-built-2026-12-31-the-gesture-logic-no-screen-yet).

**Left, in this order, none of it blocked on the owner**:

1. **The PC screen and the phone's scan screen** (UI, Paraglide strings): the QR (a QR image library is not yet a
   dependency of the web build, check `qr.ts` and the phone's scanner first), the single confirmation sentence "Cet
   ordinateur pourra lire tous les dossiers", the passkey creation order (passkey first, then `s`, then the QR), the
   re-pairing that removes the old PC device first, and the (i) texts. The logic they call is built and tested.
2. **The browser backend of `referentSession`** (the largest part): the WASM does not mirror the Tauri commands
   (`vss_referent_chain`, `_chain_write`, `_dossier`, `_dossier_write`, `_notes`, `_identity`, the forget ledger), so the web
   needs its own held logs in IndexedDB (never taken shorter or different, the expected head, the `not-anchored` rule
   fed by `runPcPairing`'s anchor) over the same core functions. Every decrypted view must be dropped by `onClosed`.
3. **Opening `/vss/referents` on the web** and, in the same PR, the phone-only sentences of
   [vss-dossiers](../protocols/vss-dossiers.md), [vss-referents-space](../vss-referents-space.md), the "WEB version"
   bullet and promise of [vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not), and the in-app privacy text.
4. **The e2e round trip** browser to phone through the mailbox (test of the slices page).
5. **A report read on the PC**, on dev: one filed from the web and one from a phone open on the paired PC, and an
   answer is read back with the follow-up code. It proves the PC reads the
   [X-Wing seals](../protocols/vss-sealing.md) (added 2027-01-01).

**Reading owed, gating 3 (the former PC-reading entry, merged here 2027-01-01)**: the key store of slice 2 ([slices](../protocols/vss-referent-pc-slices.md#slice-2-built-2026-12-24-the-pc-key-store)) is unreachable code with a typed no-PRF refusal and no fallback, so it merged without this reading (lead, 2026-12-24, reversible). On the lead's bench, Windows Hello with Chrome, and Touch ID with Safari, each create a passkey with the PRF extension and return an output at an assertion; note for each whether the creation's backup flags say the passkey is synced, and write both into the slices page. Needs the person at a PC and a Mac: not a reading the lead can take alone.
**Refused until `1.12.3`'s stable, which carries slice 0, has served dev and both stores** (it has).

_2026-12-25: the first entry (slices 0 to 3 and 5, target `1.12.3`) was deleted: all five slices are built and `1.12.3` shipped._

### Reading owed - reports sealed with the post-quantum key: card scan, deposit from web and phone, referent read

Due on the `1.12.7` pre-release. Built: every VSS seal is X-Wing ([vss-sealing](../protocols/vss-sealing.md)),
unit-tested in Rust and on the server. What no test shows: that a phone camera takes the card shown
[in parts](../protocols/vss-referent-devices.md#a-card-is-shown-in-parts) from a phone screen, and that the
phones and browsers run ML-KEM. The referent's read on a PC is item 5 above.

Procedure: BOTH phones must run the same build (a card part of an older build carries an 8-digit tag, which
the newer reader refuses). On dev with a pre-release carrying it, create a DEMONSTRATION scheme (an older one is gone). (1) The Mi 9T signs the genesis as root. (2) The iPhone joins: it scans the invitation, then shows its card in parts; the Mi 9T scans it and signs. Do it once the other way round (a second scheme, iPhone as root). PASS: each card is taken within 15 s, and the team page lists both. (3) File one report from a browser (web, signed out) and one from the phone app, each with a follow-up code. (4) The Mi 9T and the iPhone both open the two reports and answer; the code reads the answer on the web. (5) Team page: the old scheme, if one exists, is not listed. PASS = all five. Record the time each card scan took and the time from "Send" to "filed" on the phone.

Fixtures: a demonstration scheme on dev, two bench phones, two test accounts.

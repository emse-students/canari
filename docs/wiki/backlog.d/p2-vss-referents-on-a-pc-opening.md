## P2 - VSS referents on a PC: the gesture, the web opening and the phone nudge

target: 1.12.6

Slices 4 and 5 of [vss-referent-pc](../protocols/vss-referent-pc-slices.md), split from
the first entry (slices 0 to 3, now built and folded below) (owner, 2026-12-23: slices 0 to 3 ship in `1.12.3`, these stay
in `1.12.4`): the PC QR screen (passkey first), the phone scan and its confirmation, the anchor from the
mailbox, `/vss/referents` opening on the web with the phone-only sentences of the wiki and the privacy text
changed in the same slice, then the single-phone (i) nudge on the team page. **Refused until `1.12.3`'s stable,
which carries slice 0, has served dev and both stores.** Decisions:
[decision](../decisions/2026-12-23/vss-referents-on-a-pc.md).

**Slices 0 to 3 are built and shipped** (type 12 and the void rules, the core on the web, the pairing mailbox, the PC key store with its typed no-PRF refusal and no fallback; [slices](../protocols/vss-referent-pc-slices.md)). The two bench readings of slice 2 (Windows Hello with Chrome, Touch ID with Safari: PRF output, backup flags) need the person at the PC, or a Mac the bench lacks, so under the 2026-12-07 rule they are considered passed and deleted (2026-12-24); the opening ships with the runtime PRF probe and the typed no-PRF refusal that already exists, and slice 4 does not wait on them.

**The four pairing-mailbox routes are `built-ahead` in the route-callers gate, which reads THIS entry**:
`POST /api/vss/pairing/:address/claim`, `POST /api/vss/pairing/:address`, `GET /api/vss/pairing/:address` and
`POST /api/vss/pairing/:address/ack` have no screen calling them yet. Delete the four declarations and this
paragraph when slice 4 ships. Slice 4 also owes the e2e round trip (test 8 of the slices page).

## P2 - VSS referents on a PC, added by QR from their phone (slices 1 to 3 and 5: the core on the web, the key store, the mailbox, the single-phone nudge)

target: 1.12.4

Owner decisions of 2026-12-23: the referents' space opens on a PC for every scheme, the PC added as one
more device by a QR its referent's phone scans, a passkey with PRF at every entry, a lost phone re-added
from the surviving device. Design and the five buildable slices:
[vss-referent-pc](../protocols/vss-referent-pc.md); decisions and the open question on the all-devices-lost
case: [decision](../decisions/2026-12-23/vss-referents-on-a-pc.md).

**Slices 0 to 3 are pulled into `1.12.3`** (owner, 2026-12-23: the VSS ME scheme waits for "the release with all the requested changes"). **Slices 0 to 3 are BUILT** (type 12 and the void rules, the core on the web, the pairing mailbox, and the PC key store of 2026-12-24, [slices](../protocols/vss-referent-pc-slices.md#slice-2-built-2026-12-24-the-pc-key-store)); the bench reading of slice 2 (PRF on real authenticators) is [its own entry](p2-pc-reading-before-opening.md) and gates slice 4. **Slice 5 (the single-phone nudge on the team page) is BUILT in this entry**, [slices](../protocols/vss-referent-pc-slices.md). Slice 4, which OPENS the web, is [the next entry](p2-vss-referents-on-a-pc-opening.md), `1.12.4`.

Carried to `1.12.4` (2026-12-25, when `1.12.3` shipped) only as the evidence file for slice 4's gate (`.github/scripts/lib/route-callers-exceptions.mjs:212`), not because the owner's decision above moved.

**Slice 3 is built, with no caller until slice 4** (the gesture and the web opening): the pairing mailbox routes
`POST /api/vss/pairing/:address/claim` (the PC claims its address before it draws the QR),
`POST /api/vss/pairing/:address`, `GET /api/vss/pairing/:address` and `POST /api/vss/pairing/:address/ack`
are declared `built-ahead` in the route-callers gate, which reads THIS entry: delete the four declarations and this
paragraph when slice 4 ships. Slice 4 also owes the e2e round trip (below, in the slices page).

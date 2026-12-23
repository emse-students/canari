## P2 - VSS referents on a PC, added by QR from their phone

target: 1.12.4

Owner decisions of 2026-12-23: the referents' space opens on a PC for every scheme, the PC added as one
more device by a QR its referent's phone scans, a passkey with PRF at every entry, a lost phone re-added
from the surviving device. Design and the five buildable slices:
[vss-referent-pc](../protocols/vss-referent-pc.md); decisions and the open question on the all-devices-lost
case: [decision](../decisions/2026-12-23/vss-referents-on-a-pc.md).

**Slice 3 is built, with no caller until slice 4** (the gesture and the web opening): the pairing mailbox routes
`POST /api/vss/pairing/:address/claim` (the PC claims its address before it draws the QR),
`POST /api/vss/pairing/:address`, `GET /api/vss/pairing/:address` and `POST /api/vss/pairing/:address/ack`
are declared `built-ahead` in the route-callers gate, which reads THIS entry: delete the four declarations and this
paragraph when slice 4 ships. Slice 4 also owes the e2e round trip (below, in the slices page).

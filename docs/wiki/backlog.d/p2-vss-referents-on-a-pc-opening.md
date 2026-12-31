## P2 - VSS referents on a PC: the gesture and the web opening

target: 1.12.6

Slice 4 of [vss-referent-pc](../protocols/vss-referent-pc-slices.md), split from
the first entry, since deleted (built, 1.12.3) (owner, 2026-12-23: slices 0 to 3 ship in `1.12.3`, these stay
in `1.12.4`): the PC QR screen (passkey first), the phone scan and its confirmation, the anchor from the
mailbox, `/vss/referents` opening on the web with the phone-only sentences of the wiki and the privacy text
changed in the same slice. **Slice 4a (the pairing core of mls-core) is built, see the slices page; left: the web client of the mailbox, the phone scan, the PC screens and the browser backend of the space.** Slice 5 (the single-phone nudge) left this entry: it is built (1.12.3). **Refused until `1.12.3`'s stable,
which carries slice 0, has served dev and both stores.** Decisions:
[decision](../decisions/2026-12-23/vss-referents-on-a-pc.md).

**Slice 3 is built, with no caller until this slice** (the gesture and the web opening): the pairing mailbox routes
`POST /api/vss/pairing/:address/claim` (the PC claims its address before it draws the QR),
`POST /api/vss/pairing/:address`, `GET /api/vss/pairing/:address` and `POST /api/vss/pairing/:address/ack`
are declared `built-ahead` in the route-callers gate, which reads THIS entry: delete the four declarations and this
paragraph when slice 4 ships. Slice 4 also owes the e2e round trip (see [the slices page](../protocols/vss-referent-pc-slices.md)).

_2026-12-25: the first entry (slices 0 to 3 and 5, target `1.12.3`) was deleted: all five slices are built and `1.12.3` shipped; the route evidence moved here._

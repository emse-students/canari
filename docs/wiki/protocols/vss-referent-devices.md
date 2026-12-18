# VSS referent devices - cooptation, anchoring, the journal

**Split from [vss-dossiers](vss-dossiers.md) (2026-12-18), which keeps the sealing and the chain rules.**
The screens that use this: [vss-referents-space](../vss-referents-space.md).

## Cooptation is face to face

The server would relay the newcomer's keys and could swap them, so it
relays nothing: two QR codes pass between the screens. The INVITATION (`canari-vss-invite:<dispositif
hex>:<length>:<head hex>`) is on the referent's screen. **A referent phone keeps no chain on the
server's word alone**: the first one it remembers must contain a head it learned elsewhere - that
invitation, or the genesis it signed itself as root - and a chain served before any such head is shown
nowhere and kept nowhere (`not-anchored`); a head recorded later is checked at every sync until a chain
holding it is kept. The CARD (`canari-vss-card:<dispositif hex>:<base64 of lp(account) || device card>`)
is on the newcomer's; the referent's phone signs from what it scanned, and refuses a card whose device
did not consent to that account there. **For a lost phone BOTH signers scan it, the approver
included**: a card is only its device's own word, so the approval of a proposed `add-device` carries
the card the approver scanned and is refused unless it names that very device and account
(`referent::chain_action`). The genesis signs what an administrator typed and the server serves, so its
confirmation shows the name, the demonstration flag and the creator before it is signed.

## The journal

**It names a referent only for an entry their device signed**: an unparsed or unsigned entry
is nobody's, since anybody can put another device's id in front of garbage.

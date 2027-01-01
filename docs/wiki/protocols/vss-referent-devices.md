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

## A card is shown in parts

The card holds an [X-Wing key](vss-sealing.md#sizes-and-ceilings), so its text (about 1850 characters) fits
no symbol a phone reads off a phone. `ShownCode` draws it as several codes in turn, each
`canari-vss-part:<i>:<n>:<hash>:<piece>` with 300 characters of the text, the density the codes already had.
`<hash>` is 16 hex digits of the SHA-256 of the WHOLE text, checked once the pieces are joined: a text that
does not match (a substituted frame) is logged and read again from the start. `CodeScanner` keeps the pieces and
takes the text once it has all of them, in any order
(`frontend/src/lib/vss/referent/qrParts.ts`). The 400 ms a piece stays up is display only: no decision
waits on it. Nothing leaves the two screens, which is why the key is not fetched from the server by its
hash (chosen 2027-01-01, reversible). The invitation is short and stays one code. A PC's card, when its
screen is built, goes through the same component.

## A wipe is gated on the held chain

A phone keeps no chain on the server's word alone, and destroys none on it either. The 410 `retired-scheme`
answer only asks; `forget_scheme_files` (`src-tauri/src/commands/vss.rs`) reads the first entry of the chain
it holds and wipes only if it carries the classical label. A server that is wrong or hostile cannot make a
phone destroy a live scheme: the wipe is refused, logged as an error, and everything is kept. With no chain
held nothing is deleted. A log that does not read is kept and listed once in `unreadable-kept.txt`.

## The journal

**It names a referent only for an entry their device signed**: an unparsed or unsigned entry
is nobody's, since anybody can put another device's id in front of garbage.

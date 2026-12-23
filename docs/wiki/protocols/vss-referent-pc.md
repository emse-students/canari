# VSS referents on a PC - added by a QR scanned from their phone

**Design only (2026-12-23, revised the same day after a deep review); nothing here is built.** Decisions:
[vss-referents-on-a-pc](../decisions/2026-12-23/vss-referents-on-a-pc.md). It extends
[vss-referent-devices](vss-referent-devices.md) (cooptation, anchoring) and
[vss-dossiers](vss-dossiers.md) (the chain). Today the space opens in the phone apps only and refuses
the web ([vss-referents-space](../vss-referents-space.md#the-screens)).

## The idea in one line

**A PC is one more device of the same referent, in the same chain, but a device that READS AND WORKS
and never governs.** It is added by the same signed `add-device` entry as a second phone; what is new is
the key store in a browser, one scan instead of two, and one chain rule (below).

## What a PC may do, and may not (owner, 2026-12-23)

An entry signed by a device whose admitted platform is `web` is **VOID** for: `add-device` and
`remove-device` of one's own, `add-referent`, any proposal, any approval, `succeed-root`. (Also void for
`confirm-referent`, `leave`, `remove-referents`, `genesis`: governance is the phones'.) A PC may read the
chain, read and open dossiers, seal the keys it owes (the walk), write in a dossier's talk and notes, and
`publish-form` is NOT among its rights either (it changes what every depositor sees).

Why: a trapped page on an unlocked PC could otherwise add the attacker's device to the team and remove the
referent's phone, silently and for good. With the rule the worst a trapped page does on an unlocked PC is
read what the referent could read, for the time the space is open.

**Consequence, said plainly: a lost phone is re-added by a COLLEAGUE** (the strong act, root alone or two
confirmed referents), exactly as today. The PC alone cannot add a phone. A PC is therefore NOT a recovery
device, and the earlier "two devices" idea does not apply to it (see "Losing a device").

### The compatibility of the new rule (chain rules change)

The rule is a new line of the chain's judgment, and an old phone that does not know it would count a
`web` device's governing entry as valid and judge the chain differently from a new phone. Two ways:

- **A new chain label** (`canari-vss-chain-v2`): forks every existing chain and every signature, forever.
- **A release floor** (chosen, the safer): the rule ships FIRST, in the phone apps, in a stable that becomes the
  app's minimum version (the forced-update floor the app already has); only then does slice 4 open the web.
  Until then no `web` device can exist in any chain, so no old phone ever judges one.

Why the floor is safer: it forks nothing, it needs no migration of signed bytes, and the failure is closed.
A phone below the floor is told to update; it never judges a chain containing a device it cannot judge. The
rule is also written so that an unknown platform value is void for governing in a core that knows only
the phone platforms (verify this on the released cores before slice 4, and ship the floor if any accepts
an unknown platform).

## The flow (what the referent sees)

1. On the PC, `/vss/referents` shows **one QR** and one line: "Scannez avec votre téléphone Canari" and an (i).
2. On the phone (already a referent device, space open behind its biometric sheet), the camera scans it.
   The phone shows ONE confirmation in ITS OWN store-code wording: "Cet ordinateur pourra lire tous les
   dossiers de ce dispositif." Yes.
3. The PC, which already holds its passkey (made BEFORE the QR was shown), shows the space.
4. Every later entry on the PC: the passkey prompt. Leaving the space closes it.

**A PC needs no camera and no typed line**: it is only ever the newcomer, so it SHOWS the QR and the phone
scans it. (The typed-line branch of the first draft is deleted with the rule: nothing needs a PC to read.)

### What happens under the QR

- **Order**: the PC makes the passkey and wraps its secret FIRST, then draws the QR. No unfinished
  ceremony leaves an orphan device in a chain.
- **The card has its own prefix**, `canari-vss-pccard:<dispositif hex>:<card>` plus `s` (16 random bytes made
  by the PC, never sent to the server). The phone refuses a `pccard` whose platform is not `web`, whose
  account is not its own, or whose dispositif is not one it serves; it refuses a plain `canari-vss-card`
  from this gesture, and a PC card on the colleague-cooptation screen. **The phone never shows the card's
  platform or browser text as proof**: the card is the newcomer's own word.
- **The anchor comes back through a sealed mailbox, not a second QR.** After signing `add-device` the phone
  posts to a mailbox, frozen as:
  - address = HKDF-SHA-256(ikm = `s`, salt = `canari-vss-pair-v1`, info = `address`), 32 bytes;
  - key = HKDF-SHA-256(ikm = `s`, salt = `canari-vss-pair-v1`, info = `key`), 32 bytes, AES-256-GCM;
  - nonce = 96 random bits, sent in the clear before the ciphertext;
  - AAD = `dispositif || PC device id || lp(account)`;
  - body = `len(4) || head(32)` (the chain's length and head hash).
  The PC opens it and takes that head as its anchor, **and refuses an anchor whose chain does not admit
  its own device id**. Its first chain is kept only then (`not-anchored` stays).
- **The mailbox**: a post is accepted only from the PC's own account (the signed-in referent, the phone's
  session); a read is idempotent until the PC acknowledges or the entry expires (minutes), so a lost answer
  can be read again. The row has no account column: an address, a time, the ciphertext. Its route writes
  no access line.
- **The approver is always a phone of the referent's own account** (one signature, no colleague). A
  colleague's PC is never added by this gesture.

After the entry is in the log the existing machinery runs unchanged on the PC: it reads the chain, and the
walk hands it the past (a device in post seals the key of each dossier generation to it).

### The fake QR (accepted, with safeguards)

**What it really is**: a subverted server can serve a QR of ITS OWN device card in place of the PC's. If the
referent scans it and says yes, that device is in the team **until it is removed**, a PERMANENT reader of
every dossier sealed afterwards (not "the time the space is open"). The owner accepts this risk (decision
file), with these safeguards:

1. the phone's confirmation says what the device will be able to do ("lire tous les dossiers"), in its own
   words, and the card's text is never shown as proof;
2. the dedicated prefix and the checks above (platform `web`, own account, known dispositif);
3. **a notice to everyone**: from the chain, every OTHER device of the referent and every colleague's
   phone shows "X a ajouté un ordinateur" (the account name the referent signed, the journal's own rule),
   so an unwanted device is seen within one sync and removed by a phone;
4. the team page lists the PC beside the phones, and removing it is the ordinary `remove-device` done from
   a phone.

A web device can never govern (above), so it cannot hide itself by removing the notice's readers.

## The device key on a PC

- **A passkey made for the space** (WebAuthn, `userVerification: "required"`) with the **PRF extension**.
  Each assertion returns 32 bytes only the authenticator computes. **The relying-party id is pinned to the
  production site's exact host**, and the PRF salt is `canari-vss-web-v1:<estate name>` so that dev and
  production never share an output.
- **The device secret** (the same 32 random bytes a phone keeps, from which `referent::device_keys` derives both
  pairs) is generated once, wrapped with AES-256-GCM under a key derived (HKDF) from the PRF output, and the
  WRAPPED blob goes to IndexedDB. Without the authenticator it is noise.
- **Inside the WASM core**: the PRF output, the derived wrapping key and the unwrapped secret live in the
  core's memory only, never in a JS variable, a store, a log or storage, and are **zeroed on drop**.
- **Open at every entry**: one assertion. **The space closes on ONE deterministic event, never a timer**:
  the route is left, the page fires `pagehide`, or `visibilitychange` reports the tab hidden (the phone
  closes when the app goes to the background, and this is its twin). The core drops and zeroes the secret
  on that event. Cost: switching tabs asks for the passkey again.
- **Honest limit**: while the space is open the secret exists in the page's WASM memory, because the chain
  needs Ed25519 and X25519 pairs a browser cannot hold as non-extractable keys everywhere. "Non-extractable"
  is true at rest; in use it is the page's code that holds it. Accepted risk below.
- **Synced passkeys (owner accepts)**: on a Mac, and often with Chrome on Windows, the passkey is synced
  through the user's iCloud or Google account. Opening the space on another machine then needs that cloud
  account AND a copy of the browser's data. At creation the core reads the **backup flags** of the
  authenticator data (BE: backup eligible, BS: backup state), keeps them beside the blob, and when BE is
  set the (i) says it plainly: "Votre empreinte est synchronisée avec votre compte Apple ou Google". Nothing
  is refused for it.
- **A browser without PRF is refused with one sentence**: "Ce navigateur ne peut pas protéger vos clés :
  utilisez Chrome, Edge ou Safari récent, ou votre téléphone." No weaker fallback.
- A deleted passkey is a lost device (the blob is noise): the PC is removed and the gesture repeated.
- **The chain says so**: the device entry's platform is `web`, so the team page lists "Ordinateur" and
  colleagues see it. Phones that predate the rule label an unknown platform generically; the floor makes
  that case disappear, but the label ("Ordinateur") is added with the rule.

## Losing a device

| What is lost | What happens |
| --- | --- |
| A PC | Remove it from the team page on a phone (one tap). Add another by the gesture. |
| The phone, a PC remains | **A colleague re-adds the new phone** (strong act). The PC alone cannot, by the rule. |
| A single-phone referent | The team page shows a small (i) nudge: add a second PHONE or tablet while you still have the first. A PC does not count as a spare for this. |
| A lone root | Loses the scheme, as today: **a scheme's root coopts a second referent before real dossiers**. |

(The owner's earlier "two-device habit with a nudge", 2026-12-23, is kept for phones only; the PC leaves
the recovery set by the re-decision. Open for the owner, if wanted: the nudge's exact wording.)

### Why MiConnect's two-factor sign-in cannot hand out the keys

MiConnect (CAS, Alumni) proves WHO is asking, to the server. A key the server hands back to whoever passes
that proof is a key the server holds, and its operator (or anyone who subverts it, or a stolen session plus
a reset) could read every dossier, which undoes "a breach of the server reveals no testimony"
([vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not)). So the sign-in only lets a device
reach the mailbox, and is never a key. **No recovery code and no escrow** (owner, 2026-12-23).

## What the server learns

As for a phone, plus: a pairing happened at a time (the mailbox row, deleted on ack or expiry), and a `web`
device exists in a chain. It learns no `s`, no PRF output, no wrapped blob (IndexedDB never leaves the
browser), no head it could not already serve.

## What changes in the device chain

No entry format changes. A device's `platform` gains `web`, with the consent signature unchanged, and the
judgment gains the VOID rule above (a release floor, not a new label). `vss-dossiers` and
`vss-referent-devices` lose their phone-only sentences when slice 4 ships (listed below), and
`vss-referent-devices` gains the pointer to this page.

## The threat it does NOT cover

**A trapped page.** The server serves the PC's code at every load. A subverted server could serve a page
that, while the space is open, copies the secret or the dossier keys, or shows the fake QR above. This is a
real difference from the store-reviewed phone app. Also: **the genesis-hash pins and checkpoints come in
server-served code on the web** ([pins](vss-dossiers.md#the-referent-chain)), so a trapped page can present
a chain the pin would have refused on a phone; the web's anchor is only the phone's mailbox head. What
holds: nothing leaves a locked PC; a web device cannot govern; the exposure of a trapped page on an open
PC is the time it is open (plus the fake-QR case, bounded by the notice and a phone's removal).

## Accepted risks (owner, 2026-12-23)

1. **The web page is served by the server** (every scheme, no switch). It touches principle 1 ("vos messages
   sont à vous", [principes](../../principes.md)) and is accepted for principles 7 (simple, léger) and 2
   (l'essentiel ne se perd pas): a referent who needs a phone for every reading will skip the scheme.
2. **The fake QR**, with the four safeguards above.
3. **Synced passkeys**, said plainly behind an (i).

## The words on screen

French, short, the explanation behind an (i), via Paraglide: the QR title, the phone's one confirmation, the
refusal sentence, the sync sentence, the notice "X a ajouté un ordinateur", the phone nudge. No slug and no
jargon on the referent's screens.

## The tests that would prove it

1. **Core vector**: a card with `s` produces the same `add-device` bytes on phone and PC;
   `referent::device_keys` from one secret gives the same ids on web and native.
2. **Anchor**: a chain whose head the mailbox did not carry keeps nothing (`not-anchored`); a message sealed
   under another `s`, altered, or with another AAD (account, device) is refused; a chain that does not admit
   the PC's own id is refused. Mutation: drop the AEAD check or the admission check, the test fails.
3. **Wrap at rest** (virtual authenticator with PRF): the IndexedDB blob cannot be opened without the
   assertion; a second authenticator opens nothing; without PRF the space refuses with the sentence; the
   backup flags are read and kept.
4. **Close**: route leave, `pagehide` and a hidden tab each drop and zero the secret (a probe reads it as
   unreadable); no timer is involved.
5. **A web device never governs**: an `add-device`, `remove-device`, `add-referent`, proposal, approval and
   `succeed-root` signed by a `web` device is void, and each leaves the chain as it was. **Mutation: remove
   the rule and each of them is accepted, so the test fails.** (The first draft's test asserted the hazard,
   a PC adding a phone alone; it is replaced by this and by: a colleague's strong act adds the phone.)
6. **The phone refuses**: a `pccard` whose platform is not `web`, a `pccard` of another account, a plain card
   in this gesture, and a `pccard` on the colleague screen.
7. **The notice**: a `web` admission yields "X a ajouté un ordinateur" on the referent's other devices and on
   every colleague's phone, read from the chain alone.
8. **Mailbox**: only the PC's own account may post; the read is idempotent until ack or expiry; no account
   column; no access line.
9. **Floor**: a core below the floor refuses to judge a chain containing a `web` device (closed).
10. **Real hardware (the lead takes it on the bench)**: Windows Hello with Chrome offers PRF; Touch ID with
    Safari; the bench phone scans.

## Slices, each a PR with its gate

0. **The rule and the floor** (phones only): the VOID rule for `web` devices in the core, the label
   "Ordinateur", the release floor raised once this stable is out. Gates: tests 5 and 9, and the verification
   that released cores treat an unknown platform as void for governing. **Nothing can exist in a chain yet.**
1. **Core on the web**: the WASM core exposes the referent functions to the browser build, plus the shared
   vector. Gate: test 1.
2. **PC key store**: the PRF wrap and open, the zeroing, the closing event, the refusal sentence, the backup
   flags. Gates: tests 3 and 4, and **the bench check that Windows Hello with Chrome offers PRF** before the
   slice merges.
3. **Pairing mailbox**: one migration (an expiring table, classified with
   `infrastructure/local/migration-class.mjs --write`) and the routes. Gates: test 8, an e2e round trip.
4. **The gesture and the web opening**: the PC QR screen (passkey first), the phone scan and its
   confirmation, the notice, the anchor from the mailbox; `/vss/referents` opens on the web. **In the same
   slice**, the text that changes: the phone-only sentences of [vss-dossiers](vss-dossiers.md) (Keys),
   [vss-referents-space](../vss-referents-space.md) (intro and "the door"), the "WEB version" bullet and the
   promise in [vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not), and the in-app privacy
   text. Gates: tests 2, 6, 7 and a dev reading with a browser and the bench phone. Refused until slice 0's floor is live.
5. **The nudge**: the single-phone (i) line on the team page. Gate: a component test.

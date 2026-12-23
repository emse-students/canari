# VSS referents on a PC - added by a QR scanned from their phone

**Design only (2026-12-23); nothing here is built.** Decisions:
[vss-referents-on-a-pc](../decisions/2026-12-23/vss-referents-on-a-pc.md). It extends
[vss-referent-devices](vss-referent-devices.md) (cooptation, anchoring) and
[vss-dossiers](vss-dossiers.md) (the chain). Today the space opens in the phone apps only, and refuses
the web ([vss-referents-space](../vss-referents-space.md#the-screens)).

## The idea in one line

**A PC is one more device of the same referent**, in the same chain, added by the same signed
`add-device` entry as a second phone. Nothing new is invented in the chain; the new work is the key
store in a browser, and one scan instead of two.

## The flow (what the referent sees)

1. On the PC, `/vss/referents` shows **one QR** and one line: "Scannez avec votre téléphone Canari".
   (i): what this does, in three sentences.
2. On the phone (already a referent device, space open behind its biometric sheet), the camera scans it.
   The phone shows ONE confirmation: "Ajouter cet ordinateur ? (Windows, Chrome)" and the account name.
   Yes.
3. The PC asks for its passkey (Windows Hello, Touch ID, a security key) once, to seal its key. Done:
   the PC shows the space.
4. Every later entry on the PC: the passkey prompt, nothing else. Leaving the space closes it.
5. A lost or new phone: same gesture from the PC, with the roles reversed (below).

### What happens under the QR

The PC (the newcomer) and the referent's phone (the approver) already know how: this is the CARD of
[cooptation](vss-referent-devices.md#cooptation-is-face-to-face). Two things differ, to get to ONE scan.

- **The card carries a pairing secret `s`** (16 random bytes, made by the PC, never sent to the
  server). The QR is `canari-vss-card:<dispositif hex>:<card>` plus `s`.
- **The anchor comes back through a sealed mailbox, not a second QR.** Today the newcomer must learn a
  chain head from the referent's screen (the INVITATION), since "the server's word alone" anchors
  nothing. Here the phone, after signing `add-device`, posts to a short-lived mailbox addressed
  `SHA-256("canari-vss-pair-v1" || s)` a message sealed under a key derived from `s`
  (AES-256-GCM): the chain head it holds and its length. The PC polls that address, opens it,
  and takes that head as its anchor. The server relays ciphertext it cannot read or forge: it never saw `s`,
  which crossed the room optically. A swapped card is the one attack left, and it is the one the
  phone's confirmation line catches (the platform and browser named on it are the card's own word,
  signed by the device).
- The mailbox entry is deleted when read and expires in minutes (`vss_pair_mailbox`, no
  account column: it names a hash, a time and ciphertext).
- **The approver is always the referent's own phone**: `add-device` of one's OWN account needs one
  device, so a referent never needs a colleague to add their PC (the `own` row of the table in
  [vss-dossiers](vss-dossiers.md#the-referent-chain)). A colleague's PC is never added by this gesture.

After the entry is in the log, the existing machinery runs unchanged on the PC: it reads the chain
(anchored), and the walk hands it the past, as for any new phone (a key per dossier generation is sealed to its
devices by a device already in post).

## The device key on a PC

The phone's guarantee is "a key usable only through the owner's presence". The browser equivalent:

- **A passkey made for the space** (WebAuthn, discoverable not required, `userVerification:
  "required"`) with the **PRF extension**: each assertion returns 32 bytes only the authenticator can
  compute, bound to its credential and to a salt (`canari-vss-web-v1`).
- **The device secret** (the same 32 random bytes the phone keeps, from which `referent::device_keys`
  derives both pairs) is generated once, wrapped with AES-256-GCM under a key derived from the PRF
  output (HKDF), and the WRAPPED blob goes to IndexedDB. Without the authenticator, the blob is noise;
  copying the browser profile opens nothing, as on the phone.
- **Open at every entry**: one assertion; the unwrapped secret lives in a closed module scope, never
  in a store, a log or storage, and is dropped when the space is left, the tab is hidden for good or
  the page unloads - the same close the phone does.
- **Honest limit**: the secret exists as bytes in the page's memory while the space is open, because the
  chain needs Ed25519 and X25519 which WebCrypto cannot hold as a non-extractable pair on every
  browser. "Non-extractable" is true AT REST; in use it is the page's code that holds it. That is the
  accepted risk below. The signing and sealing run in the same WASM core as the phones, so the code
  is not a second implementation to keep in step.
- **A browser without PRF** (some Firefox and older systems) **is refused with one sentence**:
  "Ce navigateur ne peut pas protéger vos clés : utilisez Chrome, Edge ou Safari récent, ou votre
  téléphone." No weaker fallback (no password, no stored key): a fallback is a signal, never a path.
- A passkey that is deleted by the user is a lost key: the PC is a lost device, re-added by the gesture.
- **The chain says so**: the device entry carries its platform (`web`), so the team page lists "Ordinateur
  (Chrome, Windows)" and every colleague can see it; removing it is the ordinary `remove-device`.

## Losing a phone, or a PC

Two devices of one person are the recovery. **Every device can add another for its own account, alone,
by the same QR**, so:

| What is lost | What the referent does |
| --- | --- |
| The phone, the PC remains | The new phone installs Canari, signs in and shows its QR; the PC's webcam scans it (or the PC types the line the phone shows, below) and signs alone. The lost phone is then removed from the team page, one tap. |
| The PC, the phone remains | Nothing to recover; remove the PC from the team page, add another by the usual flow. |
| Both | A colleague approves the new phone (strong act, root alone, else two referents), as today. A lone root loses the scheme, as today: **a scheme's root coopts a second referent before real dossiers**, unchanged. |

**Who scans.** The newcomer always SHOWS (QR, plus the same secret `s` as a typed line); the approver
is the device that can read it. A phone always has a camera, a PC often does. When the surviving PC finds no
camera, it asks for the typed line: `s` as 26 Crockford characters, the follow-up code's alphabet
([vss-dossiers](vss-dossiers.md#keys)). The mailbox mechanism is the same; this is one branch of the
same screen, shown only when no camera is found.

### Why MiConnect's two-factor sign-in cannot hand out the keys

MiConnect (CAS, Alumni) proves WHO is asking, to the server. A key the server can give back to
whoever passes that proof is a key the server holds, and the server's operator (or anyone who
subverts it, or a stolen session plus the school's reset) can then read every dossier. That undoes the
promise "a breach of the server reveals no testimony" ([vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not)),
which is why the scheme has no recovery key today. So the account sign-in is used for what it is good
at (letting a device ask the mailbox, rate limits) and never as a key.

### The options for the case "all devices lost" (owner to choose)

- **A (recommended): the two-device habit, nothing more.** The team page shows a quiet (i) line to a
  referent with a single device ("Ajoutez votre ordinateur : si vous perdez ce téléphone, vous
  ne perdez rien"). Cost: a lone root with one device and no colleague still loses the scheme; the
  existing rule (a second referent before real dossiers) stays the answer.
- **B: a printable recovery code per referent** (130 random bits, like the follow-up code), made on the
  device, derived into a device that can be added alone. The server learns nothing. Cost: one more
  thing to keep safe, and anyone who finds the paper is that referent. A lost paper is lost the same
  way a lost phone is.
- **C: escrow behind the MiConnect sign-in.** The keys are wrapped for a server-held key that
  the sign-in releases. Simplest for people ("I log in, I have my keys"), and it ends the promise above: the
  server's operator can read every dossier. Refused by principle 1 unless the owner decides
  otherwise, and then the screens and the privacy text must say so.

## What the server learns

Same as for a phone, plus: that a pairing happened at a time (the mailbox row, deleted at once) and
that a `web` device exists in a chain (already public to the chain's readers). It learns no `s`, no head
it could not already serve, no PRF output, no wrapped blob (IndexedDB never leaves the browser). The
nginx rule for the mailbox route writes no access line, like the key lookups.

## What changes in the device chain

Nothing in the entry formats. A device's `platform` gains the value `web`, with the consent signature
unchanged. `vss-referent-devices` loses its sentence "the web app says it opens on a phone" and gains
this page. The `add-device` of one's own account stays a single signature. The core's
`not-anchored` rule is kept: the PC's first chain is kept only once the mailbox head is in it.

## The threat it does NOT cover

**A trapped page.** The server serves the PC's code at every load. A subverted server could serve a
page that, while the referent has unlocked the space, copies the secret or the dossier keys, or shows
a pairing screen that asks the phone to add an attacker's browser. Compared with the phone app, which is
fixed code reviewed at the store, this is a real difference. What still holds:

- nothing leaves a locked PC: the secret at rest is wrapped under the authenticator, and a trapped
  page cannot unwrap it without a user-verified passkey assertion, which the browser raises visibly;
- a rogue device cannot be added silently: the phone confirmation names the platform and browser;
- the exposure is the time the space is open, and the entry in the journal (`web` platform) shows
  it to colleagues, who can remove the device.

## Accepted risk (owner, 2026-12-23)

The web page is served by the server, so a compromised server could steal what a referent has open on
a PC. **The owner accepts it**, for every scheme, with no per-scheme switch. It touches principle 1
("vos messages sont à vous", [principes](../../principes.md)) and is accepted because principle 7
(simple, léger, agréable) and principle 2 (l'essentiel ne se perd pas) weigh on the other side: a
referent who must find a phone for every reading will skip the scheme, and the dossiers are
then in a form worse than ours. The compensations are those above, and the page text in
[vss-reporting](../vss-reporting.md#what-we-promise-and-what-we-do-not) is changed from "the installed app
does not have this weakness, referents use it only" to say what a PC adds.

## The words on screen

French, short, the explanation behind an (i), via Paraglide: the QR title, the one confirmation on
the phone, the passkey prompt (the browser's), the refusal sentence, the single-device nudge. No slug,
no "dispositif" on the referent's screens beyond the scheme's own name; the (i) explains in three sentences "this
computer becomes one more of your devices, protected by your fingerprint or Windows Hello".

## The tests that would prove it

1. **Core vector**: a card with `s` produces the same `add-device` bytes on phone and PC;
   `referent::device_keys` from one secret gives the same ids on web and native (vector file shared).
2. **Anchor**: a PC given a chain whose head the mailbox did not carry keeps nothing (`not-anchored`);
   a mailbox message sealed under another `s`, or altered, is refused. Mutation: drop the AEAD check and the
   test fails.
3. **Wrap at rest** (browser test with a virtual authenticator, PRF on): the blob in IndexedDB
   cannot be opened without the assertion; a second authenticator opens nothing; with PRF off the space
   refuses with the sentence.
4. **Close**: leaving the route, hiding the tab and unloading drop the secret (a probe reads it
   as unreadable afterwards).
5. **Recovery**: PC alone adds a new phone for the same account with ONE signature; a PC cannot add a
   colleague's device; both lost needs the strong act (existing tests).
6. **Mailbox**: no account column, deleted on read, expiry, rate limit, and no access line written.
7. **Real hardware**: Windows Hello on a Windows PC, Touch ID on a Mac, the bench phone for the scan (a
   reading owed to the owner's hand is considered passed, per CLAUDE.md).

## Slices, each a PR with its gate

1. **Core on the web**: the WASM core exposes the referent functions to the browser build (the
   phone-only gate removed from the core, not from the screens), plus the shared vector. Gate: test 1.
2. **PC key store**: the PRF wrap and open, the close, the refusal sentence and its string. Gate: tests 3 and 4.
3. **Pairing mailbox**: one migration (an expiring table, classified with
   `infrastructure/local/migration-class.mjs --write`) and the two routes, no access line. Gate: test 6 and
   an e2e of the sealed round trip.
4. **The gesture**: the PC QR screen, the phone scan and its one confirmation, the anchor taken from the
   mailbox, `platform: web` on the team page. Opens `/vss/referents` on the web (the refusal is
   removed). Gates: tests 2 and 5 (the PC side), and a dev reading with a browser and the bench phone.
5. **Recovery and nudge**: the reversed roles, the typed-line branch for a PC without a camera, the
   single-device (i) line, the threat text in `vss-reporting`. Gate: test 5 whole.

Slice 5 holds the option B or C code only if the owner picks it; A needs none.

## Open questions

See the decision file: the all-devices-lost option (A, B or C), and whether the PC's confirmation on the
phone should also be required at every entry (not recommended: the passkey is the gate the owner kept).

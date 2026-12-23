# VSS referents may use the space on a PC (2026-12-23)

**Charter**: principle 1 (vos messages sont à vous) accepts a residual risk for principles 7 (simple) and
2 (l'essentiel ne se perd pas), [principes](../../../principes.md). Owner decisions, recorded so they are not asked again.

- **PC access is allowed, everywhere, for every scheme.** No per-scheme switch ("Partout, toujours
  permis"). Before: the space opened in the phone apps only.
- **It must be the simplest thing to understand and use.** The owner's idea: the PC shows a QR, the
  referent's own phone, already linked to their account, scans it. MiConnect is already protected by two
  factors through its sources (CAS, Alumni). The design is one QR, one confirmation on the phone, one passkey
  prompt on the PC ([vss-referent-pc](../../protocols/vss-referent-pc.md)).
- **The risk is accepted**: the page is served by the server, so a compromised server could serve a trapped
  page and take what a referent has open. Accepted because the alternative (a phone for every reading)
  costs the scheme its use, and the compensations hold: the key is wrapped at rest under a passkey,
  open only at an entry, closed on leaving, the device is named `web` in the chain, and a `web` device
  can never govern (below).
- **A lost phone is survived by a colleague** (see the re-decisions below, which replace the first idea of a
  PC re-adding it). MiConnect sign-in alone does not give the keys back: the server's operator could then
  read the dossiers.
- **Unlock at every entry and close on leaving are kept** (owner: "Le garder tel quel"): on a PC, a
  passkey (Windows Hello, Touch ID) with PRF; a browser without it is refused with one sentence.
- **UI text minimal, the explanations behind an (i).**

## Decided afterwards (owner, 2026-12-23, all the recommended options)

1. **No phone confirmation at each PC entry**: the passkey unlock is the gate.
2. **A PC reads and works, and never governs.** An entry signed by a `web` device is VOID for add-device,
   remove-device (own), add-referent, propose, approve and succeed-root (chosen after the deep review found a
   trapped page could add a server device and remove the referent's phone). Consequence: **a lost phone is
   re-added by a colleague**; the PC alone cannot. This REPLACES the earlier answers "two devices re-add each
   other" and "a camera-less PC types a line": a PC is only ever the newcomer and shows the QR, so neither is
   needed. Still decided: all devices lost = a colleague re-adds; a small (i) nudge for a single-phone
   referent; NO recovery code, NO MiConnect escrow.
3. **The fake QR is accepted with safeguards.** A subverted server can serve a QR of its own device card; if
   scanned, that device is PERMANENT until removed (not "while the space is open"). Safeguards: the phone says
   "Cet ordinateur pourra lire tous les dossiers" in its own words and never shows the card's OS or browser text
   as proof; PC cards have their own prefix and the phone refuses a non-`web` platform or another account; every
   other device of the referent and the colleagues' phones are told "X a ajouté un ordinateur" from the chain.
4. **Synced passkeys are accepted and said plainly** behind an (i): opening needs the cloud account (Apple or
   Google) AND a copy of the browser data. The backup flags are read and kept.
5. **The rule's compatibility** (lead's decision, reversible): a NEW wire entry type 12 `add-own-web-device`,
   the only way a PC is admitted; type 4, add-referent, genesis and a strong add-device carrying a `web` card are
   void; every chain entry signed by a `web` device is void. An old phone returns update-required at the PC's
   admission, for that scheme only. This replaces the release floor of the first design (a server could stop
   sending the floor, released cores do not enforce a platform byte, and a global floor locks everyone out), and
   no new chain label. Dossier-level steps stay allowed from a PC on purpose.
6. **A copied PC key is accepted, with rotation.** One load of a trapped page while the space is open can copy the
   PC's own secret and read every later dossier generation sealed to it, silently, as long as the PC stays in the
   team. Mitigation: re-pairing removes the old PC device first; an (i) advises re-pairing from time to time.

## Which release (owner, 2026-12-23)

The owner waits for "the release with all the requested changes" before starting VSS ME, so **slices 0 to 3
are pulled into `1.12.3`** and slices 4 and 5 (the gesture, the web opening, the nudge) stay in `1.12.4`
([backlog](../../backlog.d/p2-vss-referents-on-a-pc.md), [the opening](../../backlog.d/p2-vss-referents-on-a-pc-opening.md)).
The web still opens only once `1.12.3`'s stable, which carries slice 0, has served dev and both stores.

## Slice 0 built (2026-12-23)

Type 12 `add-own-web-device`, `PLATFORM_WEB = 3`, the void rules, the label "Ordinateur", the notice and its
push; nothing creates a type-12 entry (no request kind in `referent.rs`, no UI). Points the design left open,
taken as the reversible option:

- **The platform byte is 3.** A name in the old chains, a rule now: `check_new_device(.., web)` refuses a `web`
  card on every road but type 12, and refuses a non-`web` card on type 12.
- **Void reasons**: an entry signed by a `web` device is `Authority` (no new reason, so `void-reasons.json`
  and the wire codes are unchanged); a `web` card on type 4, add-referent, genesis or a strong add-device
  (also through an approval) is `Device`.
- **The last PHONE cannot be removed while a PC remains** (`remove-own-device` is void `Subject`): a PC cannot
  govern, so it would strand the referent. The design's "a PC is no spare" made rule; a PC itself is removed by
  a phone as usual.
- **The push goes to every account in post once the entry stands**, the signing referent's account included
  (the push is per account, so their OTHER devices are told; the signing phone gets it too). It is the
  neutral `social_quiet_activity` push, after the commit, never for a restore or a duplicate
  (`webDeviceNotice` in `vss-chain.ts`).
- **The notice on screen** is read from the chain on the team page: one line per PC still in post, "X a ajouté
  un ordinateur" with an (i), so it stays in view until a phone removes the device. The journal also words it.
- **The released-core gate** (test 9). The standing test feeds this core entries of types no core knows (0, 13,
  14, 255) and asserts `UpdateRequired` with the chain untouched: that is exactly what a core released before type 12
  does on 12 (`ChainAction::read`'s catch-all, then `push` returns before any state changes). The real thing was also run
  once against the released tag `v1.12.2`'s `chain.rs` on the fixture's type-12 entry (result in the pull request).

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

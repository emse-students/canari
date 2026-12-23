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
  open only at an entry, closed on leaving, and the device is named `web` in the chain.
- **A lost phone is survived by a second device**: any device re-adds a new phone for the same account
  by the same QR gesture, alone. MiConnect sign-in alone does not give the keys back, since the server's
  operator could then read the dossiers; an explicit option below.
- **Unlock at every entry and close on leaving are kept** (owner: "Le garder tel quel"): on a PC, a
  passkey (Windows Hello, Touch ID) with PRF; a browser without it is refused with one sentence.
- **UI text minimal, the explanations behind an (i).**

## Decided afterwards (owner, 2026-12-23, all the recommended options)

1. **All devices lost**: the two-device habit, with a small (i) nudge on the team page for a referent with
   a single device; otherwise a colleague re-adds the new phone. NO recovery code, NO MiConnect escrow.
2. **A PC without a camera**: a short typed pairing line, shown only when no camera is found.
3. **No phone confirmation at each PC entry**: the passkey unlock is the gate.

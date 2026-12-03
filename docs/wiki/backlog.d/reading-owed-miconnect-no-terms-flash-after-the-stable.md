## Reading owed - MiConnect shows no "Conditions d'utilisation" page when nothing is owed, and no mojibake in flow titles (#4280)

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built in #4280, applied to MiConnect only by a stable** (its blueprints and the two cache timeouts are
written by the stable's deploy, [cicd](../cicd.md)); dev and production SHARE `miconnect.emse.fr`, so no
alpha can show it.

**The BEFORE state, read 2026-11-30 on `1.8.4-alpha.4`** (W3 on dev, the `password-login` flow, recorder polling
tab titles every 30 ms): after the password step the tab title read "Conditions d&#39;utilisation de
MiConnect - MiConnect" for about 0.7 s before the redirect to the application - the flash, and the
mojibake (`&#39;`). Both are the defect the fix names.

**What closes it**, after the 1.8.4 stable is deployed: the same recording on a fresh sign-in shows NO title
containing "Conditions" between the password step and the callback, and the TOTP setup and the terms flows
(if one is owed) show their titles with a real apostrophe. A flash or `&#39;` after the stable is a P1 for
the MiConnect blueprint, not a note.

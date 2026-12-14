## P2 - GDPR compliance: the open items of the register (2026-10-16)

target: 1.10.3

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

P2. From the owner's GDPR review; the substance is [register-of-processing](../compliance/register-of-processing.md#9-open-items-summary), and what only the school's DPO can answer is [dso-dossier](../compliance/dso-dossier.md). OPEN, each with its page: (a) the school's role (joint controller or provider) and a written hosting agreement with the DSI, including incident notice ([dso-dossier](../compliance/dso-dossier.md)); (b) the transfer safeguards of Google FCM, Apple APNs, Cloudflare, Google Safe Browsing and KLIPY, documented or left "to be confirmed" in the privacy policy section 5; (c) the HOST's logs and security tooling kept 90 days at most, the DSI's (the application side shipped in `v1.2.9`, #1959/#1962, and Authentik's `event_retention` is `days=90` since 2026-10-17); (e) the database dumps encrypted; (g) the legacy cotisations' end date, the DPO's opinion (the dev estate's full copy was wiped on 2026-10-24); (d) and (f) shipped: account erasure (#1965, `v1.2.9`, with #2059 and #2258, [account-erasure](../account-erasure.md)) and the GIF search through the server with `klipy_cid` retired (#1960, #2016; the privacy page names the route); (h) a retention rule for `submissions`; (i) MiGallery's DPIA measures ([dpia-migallery-faces](../compliance/dpia-migallery-faces.md#6-open-measures)), controller MiTV - option C decided 2026-10-24 ([MiGallery faces](../compliance/dpia-migallery-faces.md#6-open-measures)); (j) Le Cercle: its controller, a privacy page, the leaderboards' visibility; (k) Portail-etu's legal notice fields; (l) where the request log and the breach register live off-repository; (m) unclassified media: the minting path is fixed and the classification pass is built (2026-12-08), to run on production, and a restriction flag (the `submissions.email` count is closed: 0 of 1580 on production, read 2026-12-14, the column unmapped 2026-12-08, dropped by migration 213) for Art. 18; (n) the "Jeu BDE" MiConnect client (2026-11-30, [register M1](../compliance/register-of-processing.md)): what the game keeps of the e-mail address it receives, and for how long, is its operator's (the student office) to state - no answer yet. **The privacy policy is the public face of the register: a change to one is a change to the other.**

---

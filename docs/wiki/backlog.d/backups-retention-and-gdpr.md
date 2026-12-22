## P2 - Backups, erasure and the GDPR register

target: 1.12.2

### P2 - Coherent campus backups: one design, archive encryption, a nightly restore test, one report

Each service grew its own backup, so the guarantees differ. One design for all, decided 2026-12-03 ([decisions](../decisions/owner-decisions-of-2026-12-03.md)); not built yet beyond the daily report's coverage of the Canari archive, media, Le Cercle and the hypervisor mirror (Sky and the NAS dumps are read by nothing, [map](../infrastructure/every-backup-and-who-holds-its-copy.md)):

- **Where**: on campus only. No third-party cloud. Immich photos are NOT added (the mirror suffices).
- **Archive encryption**: every archive is encrypted at rest. Backup passwords stay on the servers for
  now (owner, 2026-12-03); moving them off is a later decision.
- **A nightly restore test**: each service's latest archive is restored into a scratch target and
  checked (row counts, a sentinel), so a backup is believed because it restored, not because it was
  written ([testing-methodology](../testing-methodology.md)).
- **One unified report**: `backup-report.sh` is the one place that says, per service, when the last
  good archive was made, whether it is encrypted, and when it last restored. The rest join it.

Host names and routes stay in the private operations notes; none belongs here.

### P2 - Erasure of owed Le Cercle top-ups: four windows still open

The core is fixed ([account-erasure](../account-erasure.md)). Four windows around the Alumni merge's successor (D52) stay open:

- **A send already in flight when the duplicate's erasure moves the rows** goes out under the
  duplicate's id. Whether that money reaches the target depends on Le Cercle: a CREDIT lands on the
  duplicate's Le Cercle account, and only its D53 transfer (Le Cercle !45), in an order this side
  does not prove, carries it; a PARK under the duplicate's id is answered by payment intent on
  Canari's next re-send, which names the target. What closes it: Le Cercle's test that a credit or
  park landing under a merged-away subject, before or after its transfer, ends on the target's balance.
- **The target's erasure committing while the duplicate's social call carries `?successor=<target>`**
  moves the owed rows onto the target's id after the target's own social pass may have run: they then
  wait for the target's final settlement, or stay under an erased person's id if that pass ran first
  (the `erasedAt` close then never fires for them: the test is that a moved row of an erased target is
  closed too).
- **A restore replay** (`replayAfterRestore`) re-erases without the successor: the journal export
  carries none, so a duplicate's owed rows the backup brought back are anonymised, not moved.
- **A release that deploys core-service before social-service**: while the new core sends
  `?successor=` and the old social ignores it, a merge's erasure fails loudly (`SUCCESSOR_NOT_APPLIED`),
  but the top-ups were already anonymised by then. Either the release deploys social before core, or
  the old social refuses an unknown parameter; the test is a contract test that an unknown erasure
  parameter is refused.

### P2 - GDPR compliance: the open items of the register (2026-10-16)

P2. From the owner's GDPR review; the substance is [register-of-processing](../compliance/register-of-processing.md#9-open-items-summary), and what only the school's DPO can answer is [dso-dossier](../compliance/dso-dossier.md). Open items, each with its page (d and f shipped): (a) the school's role (joint controller or provider) and a written hosting agreement with the DSI, including incident notice ([dso-dossier](../compliance/dso-dossier.md)); (b) the transfer safeguards of Google FCM, Apple APNs, Cloudflare, Google Safe Browsing and KLIPY, documented or left "to be confirmed" in the privacy policy section 5; (c) the HOST's logs and security tooling kept 90 days at most, the DSI's (the application side and Authentik's `event_retention` are done); (e) the database dumps encrypted; (g) the legacy cotisations' end date, the DPO's opinion (the dev estate's full copy was wiped on 2026-10-24); (h) a retention rule for `submissions`; (i) MiGallery's DPIA measures ([dpia-migallery-faces](../compliance/dpia-migallery-faces.md#6-open-measures)), controller MiTV - option C decided 2026-10-24 ([MiGallery faces](../compliance/dpia-migallery-faces.md#6-open-measures)); (j) Le Cercle: its controller, a privacy page, the leaderboards' visibility; (k) Portail-etu's legal notice fields; (l) where the request log and the breach register live off-repository; (m) unclassified media: the minting path is fixed and the classification pass is built (2026-12-08), to run on production, and a restriction flag for Art. 18; (n) the "Jeu BDE" MiConnect client (2026-11-30, [register M1](../compliance/register-of-processing.md)): what the game keeps of the e-mail address it receives, and for how long, is its operator's (the student office) to state - no answer yet. **The privacy policy is the public face of the register: a change to one is a change to the other.**

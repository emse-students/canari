## P2 - Backups, erasure and the GDPR register

target: 1.12.6

### P2 - Coherent campus backups: one design, archive encryption, a nightly restore test, one report

Each service grew its own backup, so the guarantees differ. One design for all, decided 2026-12-03 ([decisions](../decisions/owner-decisions-of-2026-12-03.md)); [the map](../infrastructure/every-backup-and-who-holds-its-copy.md). Built (2026-12-25): the Canari archive's offsite copy is encrypted (2026-12-24), and `restore-test.sh` restores the newest Canari archive into a scratch PostgreSQL and checks it, its verdict read by `backup-report.sh` ([backup](../infrastructure/backup.md#the-nightly-restore-test-2026-12-25)). Built (2026-12-31): the report reads Le Cercle's offsite copy under either name (plain or `.gpg`) and the restore-test verdicts of Le Cercle and Sky; `backup-objects.sh` fails when its offsite mirror fails (it was swallowed). Decisions of 2026-12-31 (lead, owner away, reversible): Sky and Le Cercle reuse Canari's backup public key (one holder); the Sky/NAS half of the report waits for host values passed as env vars. What stays:

- **Schedule the restore test**: install the line of `infrastructure/backup/restore-test.crontab.example` in the production account's crontab (a host action; built and tested 2026-12-27); until then the report prints a NOTICE that it never ran.
- **Where**: on campus only. No third-party cloud. Immich photos are NOT added (the mirror suffices).
- **Archive encryption for the other services**: built for Le Cercle (!59) and Sky (#241), pending their merge and deploy, with Canari's public key; the NAS dumps are not encrypted at rest by this design yet. Backup passwords stay on the servers for now (owner, 2026-12-03).
- **The restore test for the other services**: built for Le Cercle (!59) and Sky (#241), pending deploy; schedule them on the host (crontab lines) and set `SKY_BACKUP_DIR` on the production crontab for the report to read Sky's.
- **One unified report**: `backup-report.sh` still reads nothing of Sky's archive and its NAS copy, nor the NAS dumps (it needs Sky's schedule and NAS path as env vars on the cron line, and a route to the NAS jobs). Blocked on those host values.

Host names and routes stay in the private operations notes; none belongs here.

### P2 - Erasure of owed Le Cercle top-ups: one window still open

The core is fixed ([account-erasure](../account-erasure.md)). One window around the Alumni merge's successor (D52) stays open (the replay and the refusal of unknown parameters built 2026-12-25, the successor erased in flight built 2026-12-28, [account-erasure](../account-erasure.md)):

- **A send already in flight when the duplicate's erasure moves the rows** goes out under the
  duplicate's id. Whether that money reaches the target depends on Le Cercle: a CREDIT lands on the
  duplicate's Le Cercle account, and only its D53 transfer (Le Cercle !45), in an order this side
  does not prove, carries it; a PARK under the duplicate's id is answered by payment intent on
  Canari's next re-send, which names the target. What closes it: Le Cercle's test that a credit or
  park landing under a merged-away subject, before or after its transfer, ends on the target's balance.

### P2 - GDPR compliance: the open items of the register (2026-10-16)

P2. From the owner's GDPR review; the substance is [register-of-processing](../compliance/register-of-processing.md#9-open-items-summary), and what only the school's DPO can answer is [dso-dossier](../compliance/dso-dossier.md). Open items, each with its page (d, f and h shipped): (a) the school's role (joint controller or provider) and a written hosting agreement with the DSI, including incident notice ([dso-dossier](../compliance/dso-dossier.md)); (b) the transfer safeguards of Google FCM, Apple APNs, Cloudflare, Google Safe Browsing and KLIPY, documented or left "to be confirmed" in the privacy policy section 5; (c) the HOST's logs and security tooling kept 90 days at most, the DSI's (the application side and Authentik's `event_retention` are done); (e) the database dumps encrypted (the offsite copy is, the host's 7-day copy stays plain by design; the policy and the register say so since 2026-12-27); (g) the legacy cotisations' end date, the DPO's opinion (the dev estate's full copy was wiped on 2026-10-24); (i) MiGallery's DPIA measures ([dpia-migallery-faces](../compliance/dpia-migallery-faces.md#6-open-measures)), controller MiTV - option C decided 2026-10-24 ([MiGallery faces](../compliance/dpia-migallery-faces.md#6-open-measures)); (j) Le Cercle: its controller, a privacy page, the leaderboards' visibility; (k) Portail-etu's legal notice fields; (l) where the request log and the breach register live off-repository; (m) unclassified media: the minting path is fixed and the classification pass is built (2026-12-08), to run on production, and a restriction flag for Art. 18; (n) the "Jeu BDE" MiConnect client (2026-11-30, [register M1](../compliance/register-of-processing.md)): what the game keeps of the e-mail address it receives, and for how long, is its operator's (the student office) to state - no answer yet. **The privacy policy is the public face of the register: a change to one is a change to the other.** Nothing here is buildable from code alone (each item needs the owner, the DPO, the DSI, a host log or a decision on a retention period; (e) follows the backups section above for the services other than Canari's offsite copy); checked 2026-12-29. **The owner's retention decisions are all built and carried by the register and the policy together** (2026-12-29): form answers one year after the form closes (C8), the community moderation journal 90 days (C47), a detached Lydia cashier row's sealed phone 30 days at most (C23); what remains is each item's own blocker above.

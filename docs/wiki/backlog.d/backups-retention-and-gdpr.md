## P2 - Backups and data protection: schedule the restore test, finish backups of the other services, and the open privacy-register items

target: 1.12.6

### P2 - Coherent campus backups: one design, archive encryption, a nightly restore test, one report

One design for all, decided 2026-12-03 ([decisions](../decisions/owner-decisions-of-2026-12-03.md)); [the map](../infrastructure/every-backup-and-who-holds-its-copy.md); what is built is in [backup](../infrastructure/backup.md). Rules that stand: backups stay on campus (no third-party cloud), Immich photos are not added, backup passwords stay on the servers (owner, 2026-12-03). The Canari restore test is scheduled by the daily `backups` job. What stays is one run to read, host actions, other repositories and one design point:

- **Read the first scheduled run** of Canari's restore test (dispatch `scheduled.yml`, job `backups`): never run against a real archive, so its limits (1 GB of memory, 25 min of restore, data on disk) are unproven; watch the host.
- **Host: schedule Sky's restore test** (its `MIGRATION.md`) in its account's crontab; until then the report says it never ran. Then one decrypt drill per key holder.
- **Host: add the lines** `SKY_BACKUP_DIR=` and `SKY_BACKUP_SSH_PATH=` (`SKY_BACKUP_SSH_HOST=` only if Sky's offsite host differs) to the crontab of the account running the `backups` job, which must be able to read Sky's directory and offsite files; then read one run of the job.
- **Owner: Le Cercle's encryption and restore test** (built, in its repository) merges and deploys production there; then on the host: the public key for the crontab account, its `infrastructure/backup/` directory refreshed, the restore-test line at 04:45, one decrypt drill.
- **Not built, other repositories and a route**: the NAS dumps (MiGallery, Immich, the wiki) are neither encrypted at rest nor read by the report; their copy jobs would write a status file on the NAS, or the NAS would get a read-only SSH route to the relay container.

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

P2. From the owner's GDPR review; the substance is [register-of-processing](../compliance/register-of-processing.md#9-open-items-summary), and what only the school's DPO can answer is [dso-dossier](../compliance/dso-dossier.md). Open items, each with its page (d, f and h shipped): (a) the school's role (joint controller or provider) and a written hosting agreement with the DSI, including incident notice ([dso-dossier](../compliance/dso-dossier.md)); (b) the transfer safeguards of Google FCM, Apple APNs, Cloudflare, Google Safe Browsing and KLIPY, documented or left "to be confirmed" in the privacy policy section 5; (c) the HOST's logs and security tooling kept 90 days at most, the DSI's (the application side and Authentik's `event_retention` are done); (e) the database dumps encrypted (Canari's offsite copy is, Sky's is built and unread, [register](../compliance/register-of-processing.md#9-open-items-summary); the host's 7-day copy stays plain by design; Le Cercle's and the NAS dumps are not, see the backups section); (g) the legacy cotisations' end date, the DPO's opinion (the dev estate's full copy was wiped on 2026-10-24); (i) MiGallery's DPIA measures ([dpia-migallery-faces](../compliance/dpia-migallery-faces.md#6-open-measures)), controller MiTV - option C decided 2026-10-24 ([MiGallery faces](../compliance/dpia-migallery-faces.md#6-open-measures)); (j) Le Cercle: its controller, a privacy page, the leaderboards' visibility; (k) Portail-etu's legal notice fields; (l) where the request log and the breach register live off-repository; (m) unclassified media: the minting path is fixed and the classification pass is built (2026-12-08), to run on production, and a restriction flag for Art. 18 (not built: what a restricted account may still do is undecided, [today by hand](../compliance/data-subject-requests.md#2-what-each-right-means-here)); (n) the "Jeu BDE" MiConnect client (2026-11-30, [register M1](../compliance/register-of-processing.md)): what the game keeps of the e-mail address it receives, and for how long, is its operator's (the student office) to state - no answer yet. **The privacy policy is the public face of the register: a change to one is a change to the other.** Nothing here is buildable from code alone (each item needs the owner, the DPO, the DSI, a host action or an undecided design); checked 2027-01-02. (b) is in the policy as "being verified"; what remains is each provider's documented safeguard. **The owner's retention decisions are all built and carried by the register and the policy together** (2026-12-29): form answers one year after the form closes (C8), the community moderation journal 90 days (C47), a detached Lydia cashier row's sealed phone 30 days at most (C23); what remains is each item's own blocker above.

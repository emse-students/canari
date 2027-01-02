# Register of processing activities (GDPR Art. 30)

Written from the code and the wiki inventories named in each row, after the owner's GDPR review.
Items marked **OPEN** are gaps or unverified facts; each is in
[backlog](../backlog.d/backups-retention-and-gdpr.md#p2---gdpr-compliance-the-open-items-of-the-register-2026-10-16)
and in the [DPO dossier](dso-dossier.md). The public face of the Canari rows is the privacy policy
(`frontend/src/routes/legal/privacy/+page.svelte`, <https://canari.emse.fr/legal/privacy>): **a change
to one is a change to the other.** The rows are split over several pages (a page stays under 3000
words); row ids (C1..C47, M1..) never change, so a code comment or a migration citing "C31" is found
through the map below.

Plain-language page (French): [tes données personnelles](../../user-guide/vos-donnees-personnelles.md). Related: [dpia-migallery-faces](dpia-migallery-faces.md), [breach-procedure](breach-procedure.md),
[data-subject-requests](data-subject-requests.md), [`SECURITY.md`](../../../SECURITY.md#what-the-server-knows)
(what the Canari server holds in clear, and why).

**Wording of encryption, 2026-12-24 (owner):** the policy and every user-facing text say "chiffre" only where the server holds no key. Post and booking-poster images carry their key in the row, the association vault and its shared notepad, the timetable link and the Lydia key sit under a server-held key: the policy (sections 2 and 8) says so, and links the plain-words page `/legal/ce-que-voit-le-serveur` ([user guide](../../user-guide/ce-que-voit-le-serveur.md)), which lists what the server can and cannot read. A change to one is a change to the other.

## 1. Controllers

| Service | Controller | Contact | Note |
| --- | --- | --- | --- |
| Canari, MiConnect, Sky, Le Cercle, Portail-etu | Association Rootz - EMSE, Maison des Eleves, 20 bd Alexandre de Fraissinette, 42100 Saint-Etienne | `bureau@rootz-emse.fr` | Le Cercle's controller is to confirm: the bar is its own association (**OPEN**) |
| MiGallery | Association MiTV | `bureau@mitv.fr` | Rootz operates the infrastructure for MiTV - a processor role with no written agreement yet (**OPEN**) |
| The school (EMSE) | provider of the identity source (CAS) and of the hosting | the school's DPO | **joint controller or provider: the question only the DPO can answer** ([dso-dossier](dso-dossier.md)) |

No representative (Art. 27) is needed: every controller is established in France. No association here
has designated a DPO; the school has one.

## 2. Canari

Data subjects, unless stated: **members**. Age floor 15 (the policy; **no age gate in code**). Columns of
every row: processing, purpose, data, basis, retention, source.

| Rows | Page |
| --- | --- |
| C1 account and directory, C2 sessions, C3 private messaging, C4 communities and salons, C25 guided helps | [accounts and messaging](register-canari-accounts-messaging.md) |
| C5 feed, C14 in-app notifications, C26 birthdays, C27 nicknames | [feed](register-canari-feed.md) |
| C6 media, C7 push, C10 link previews, C11 GIFs, C13 technical logs, C18 presence | [media, push, logs](register-canari-media-push-logs.md) |
| C16 device storage, C22 shortcuts, C29 carte, C30 agenda links, C32 seen posts, C34 drafts, C35 month calendar, C36 seen queue items, C46 event participation | [device and agenda](register-canari-device-and-agenda.md) |
| C8 associations, forms, payments, C9 legacy cotisations, C17 bookings, C23 Lydia cashiers, C24 Lydia refunds, C45 creation requests | [associations and payments](register-canari-associations-payments.md) |
| C19 live broadcasts, C20 their moderation, C21 calls | [live and calls](register-canari-live-and-calls.md) |
| C28 Minesweeper, C31 usage dashboard, C33 school mailbox, C40 diagnostic log, C41 CanaQuiz, C43 MiGallery notice | [mail and services](register-canari-mail-and-services.md) |
| C12 reports and blocks, C15 dev estate, C37-C39, C44 and C47 journals and suspension, C42 VSS scheme | [moderation and journals](register-canari-moderation-and-journals.md) |

**Account deletion** (`DELETE /api/users/me`, Settings > Supprimer mon compte) is immediate and fans out
to every service through core-service's durable erasure queue, retried until each service answers 2xx;
what each column gets is asserted against the schema ([account-erasure](../account-erasure.md)). The
bookings tables (C17) are part of social's `ERASURE_STATEMENTS` (`BOOKINGS_ERASURE_STATEMENTS`), and so
are the lives tables and their moderation records (C19, C20, `LIVES_ERASURE_STATEMENTS`).

### Calls: the early-effect decision

The calls text of the policy may take effect before calls ship (owner). The register records that this
change is judged NOT a substantial change under the policy's section 12 notice promise, because: the
audio is end-to-end encrypted; the exposure of an IP address exists only after the callee answers; a
member can refuse calls per conversation; nothing is recorded. Revisit it if any of the four stops being
true. The direct peer connection stays.

**Recipients and processors**: section 8 (the MiGallery notice of C43 adds no processor: MiGallery is a
controller sending Canari counts). **Transfers**: Google, Apple, Cloudflare, KLIPY, Automattic (Gravatar)
(section 8).

**Security measures**: end-to-end encryption of message, media and reaction CONTENT (MLS RFC 9420,
Graine); client-side media encryption (AES-256-GCM CEK); local state encrypted under a PIN-derived key
(PBKDF2-SHA256, 310 000 iterations); the server's PIN check values held as salted Argon2id under a server
secret kept outside the database once `PIN_VERIFIER_WRITE_HASHED` is on (a row written earlier is
converted at its next successful check); access token in memory, 1 h; refresh rotation with replay
detection; TLS 1.2+ (measured on the host and on Cloudflare); a web application firewall on the host
(the DSI's); no secret in the repository; the server logs group names as a byte count.

### Known erasure window: the retired association push-mute rows (accepted by the owner, 2026-12-29)

The legacy `association_push_mutes` rows (an account id and an association id, nothing else) were last written before `1.12.5`. An account erased before the table was dropped left its rows until that drop; the owner accepted this window on 2026-12-29 ([decision](../decisions/2026-12-29/association-push-mutes-erasure-window-is-accepted.md)). Social migration 272 drops the table (held, built 2026-12-31), which closes the window.

## 3. to 6. The other services

MiConnect (M1-M3), MiGallery (G1-G4, controller MiTV), Sky (S1), Le Cercle and Portail-etu (L1, L2, P1)
are on [the ecosystem sites page](register-ecosystem-sites.md); its sections keep the numbers 3 to 6.

## 7. Cross-cutting: hosting, backups, logs

| Item | Fact | Source |
| --- | --- | --- |
| Hosting | one shared host of the school, administered with the DSI, carrying `canari-prod`, `canari-dev`, Le Cercle, Sky, Portail-etu and Authentik; the DSI issues the TLS certificates and runs the host's security tooling | [estate-migration](../infrastructure/estate-migration.md) |
| Hosting agreement | **none written (OPEN)** - roles, access, incident notice, end of hosting | [dso-dossier](dso-dossier.md) |
| Legacy names | `canari-emse.fr`, `dev.canari-emse.fr`, the archives (a `301` until its route is removed) and MiGallery still pass through Cloudflare (TLS terminated at the edge) | [cloudflare-edge](../infrastructure/cloudflare-edge.md) |
| Database backups | nightly `auth_db` + `authentik_db` dumps, 14 days (about 16 with the nightly cadence): 7 days on the host and 14 on the mirror at a second school VM (split 2026-10-24; the privacy policy's "14 jours" is the longer of the two and still exact); **the offsite copy is encrypted before it leaves the host (gpg, a public key on the host and the private key held off it; since `1.12.4`, owner 2026-12-24), the 7-day local copy stays plain**; restore: decrypt with the off-host private key (`RESTORE_GPG_KEY_FILE`, `restore.sh`), then restore as usual; a lost key makes the offsite copies unreadable, a stolen offsite copy gives nothing ([restore procedure](../infrastructure/backup.md#restoring-from-an-encrypted-offsite-copy)); **the newest archive is read each night by an automatic restore test** into a throwaway PostgreSQL (no network, no volume, removed on exit; the result file never quotes data), the only reading of a backup other than a restore, named in the privacy policy ([restore test](../infrastructure/backup.md#the-nightly-restore-test-2026-12-25)) | [backup](../infrastructure/backup.md#encrypted-offsite-copy-2026-12-24) |
| Identity-provider rollback copies | a dump of MiConnect's database before each authentik upgrade, on the shared host only: 3 copies and 30 days at most (M3) | [authentik](../infrastructure/authentik-release-deploy.md) |
| Media backups | restic (encrypted repository), 14 daily / 8 weekly snapshots, no monthly one ([decision](../decisions/media-retention-2026-12-06.md)): **a deleted blob leaves the backups in about 2 months**; most blobs are client-encrypted, but `form-file` objects (CVs) and association public assets (logos) are plaintext | `infrastructure/backup/backup-objects.sh` |
| Logs | nginx `canari_redacted` format (address, request line with tokens redacted, status, referrer, user agent, plus five technical fields: request and upstream durations, upstream status, content encoding, a degraded-page marker - no personal data); json-file 10 MB x 3 per Canari container; deploy archive of the last 10 deploys; host `/var/log` under logrotate; **non-Canari containers unbounded** | [logging](../infrastructure/logging.md), [storage-and-retention](../infrastructure/storage-and-retention.md) |

## 8. Processors and recipients

| Recipient | Role | Data | Location | Safeguard |
| --- | --- | --- | --- | --- |
| The school's DSI | hosting provider / administrator of the shared host | everything at rest on the host | France | **agreement to write (OPEN)** |
| Google Firebase Cloud Messaging | processor | push token, push payload (ciphertext, sender and group names, social excerpt). A call ring (C21): `call_ring` data to every token of the members who accept calls - conversation, call and caller ids and whether the call is video, never a name; `call_ring_end` to every member device, call id and reason only. For an iPhone that asked for new-mail notices, every ten minutes a silent push carrying only `type: mail_check`. **In wake mode, the only mode for a device that declared it since 2026-12-25 (no estate switch)** ([entry](../backlog.d/push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter)), an MLS frame to a device whose app declared the wake (Android only, until iOS declares) carries only `type: wake`, an opaque random `queuedMessageId`, the `silent` bit and, on a `mentions` conversation, `notifLevel: mentions` - no name, conversation id or ciphertext; the device fetches the rest from chat-delivery. Salon, social and form pushes keep the full payload until step 2 (WP-W4). The privacy policy renders the switch's live value (`/api/version` `push.mode`) | USA | **to be confirmed** (Firebase data processing terms; DPF / SCC not documented here) |
| Apple Push Notification service | processor | device token, alert title (sender or group name); a call: the generic `Appel entrant` alert, without any name (C21); the data FCM relays to it | USA | **to be confirmed** |
| Cloudflare | processor (legacy names only) | requests, IPs, payloads outside E2E content | USA / global edge | **to be confirmed** |
| Cloudflare Realtime STUN/TURN | processor (calls, C21) | every ANSWERED call: each device's IP and the call time; RELAYED calls also the other device's IP, the duration, the volume and the E2E-encrypted media; no account identifier | USA / global edge | **OPEN (owner): which Cloudflare data processing addendum covers Realtime/TURN** |
| Google Safe Browsing | recipient | 4-byte hash prefixes of opened links (the full URL only from a build below `1.12.6`), server IP only | USA | **to be confirmed**; no user identifier sent |
| KLIPY | recipient (through chat-delivery: search, GIF images) | GIF queries (the server's address and one constant id) and GIF image requests (the server's address and a User-Agent only); a client older than the server-side path still sends its device IP | **to be confirmed** | **to be confirmed**; no user identifier sent by a current client |
| Gravatar (Automattic Inc.) | recipient (through chat-delivery: C33, [mail-client D14](../mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)) | the SHA-256 of a mail sender's address (a non-member, outside senders included), with the server's address and a constant User-Agent; never the reader's address, account or reading time. **Purpose**: show the sender's own Gravatar in the Mail tab. **Basis**: 6.1.f, legitimate interest - the reader's convenience (owner: as practical as Gmail), against a hash only, about an address its holder registered with Gravatar to have its image shown, about once a day per address; the member turns it off in one gesture | USA | **to be confirmed** (Automattic's transfer safeguard, DPF or SCC, not documented here) |
| Lydia | payment service, separate controller for the payment | payer e-mail, amount, product names; the phone numbers of an association's cashiers (C23); a refund's transaction reference and amount (C24) | France / EU | its own terms; partnership contract unsigned (backlog) |
| MiGallery (MiTV) | separate controller | avatar requests by user id | France (school host) | ecosystem |
| MiConnect / Authentik | Rootz's own service | profile claims | France (school host) | internal |
| Le Cercle | separate service | balance top-up webhooks (user id, amount, payment id); a top-up still owed when its payer deletes the account is delivered before the deletion, or anonymised when its send settles ([account-erasure](../account-erasure.md)) | France (school host) | internal |
| The host's firewall (operated by the DSI) | the DSI's security tool | IPs of requests | France | **to confirm whether signals leave the host (OPEN)** |

## 9. OPEN items (summary)

1. The school's role (joint controller or provider) and the written hosting agreement with the DSI.
2. Transfer safeguards for Google, Apple, Cloudflare, KLIPY, Automattic (Gravatar) - documented, or the text says "to be confirmed".
3. Log retention 90 days enforced (Canari containers, deploy archive, Authentik `event_retention`, non-Canari containers).
4. Database backup dumps encrypted: the OFFSITE copy is (2026-12-24), the 7-day copy on the host stays plain by design (it is the fast restore); Sky's `v1.10.0` (released 2027-01-01) encrypts its offsite copy before sending it and refuses a plain one - no production reading confirms it yet, and the plain copies sent before it age out under the 14-day offsite purge by 2027-01-17, provided the nightly run succeeds; Le Cercle's (built, pending its deploy) and the NAS dumps are not yet. (Account deletion with retries is shipped, [account-erasure](../account-erasure.md); a backup restore brings back the accounts erased since the backup, [what is not covered](../account-erasure.md#what-is-not-covered-and-why).)
5. KLIPY through the server, with no identifier: built; open until a production trace shows no reader request to KLIPY's CDN, and for clients that have not updated.
6. Legacy cotisations kept with no end date - the DPO's opinion.
7. `submissions` retention rule: DECIDED 2026-12-27 (one year after the form closes) and built.
8. MiGallery: the DPIA's measures ([dpia-migallery-faces](dpia-migallery-faces.md#6-open-measures)).
9. Le Cercle: controller, privacy page, leaderboard visibility.
10. Portail-etu: legal notice fields.
11. Which Cloudflare data processing addendum covers Realtime/TURN (calls, C21) - the owner.
12. Unclassified media (before the classes, or from older clients): a classification pass is built, to run on production (C6); and the Art. 18 restriction flag, which does not exist in code ([data-subject-requests](data-subject-requests.md)).
13. A record of each data-subject request ([data-subject-requests](data-subject-requests.md#4-the-request-log)) and of each breach ([breach-procedure](breach-procedure.md#7-the-breach-register-art-335)), kept off the repository.

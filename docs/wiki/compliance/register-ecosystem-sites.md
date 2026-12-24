# Register of processing - MiConnect, MiGallery, Sky, Le Cercle, Portail-etu (M1-M3, G1-G4, S1, L1-P1)

Part of the [Art. 30 register](register-of-processing.md). Controllers per site are in its section 1.

## 3. MiConnect (Authentik)

Sources: `infrastructure/authentik/blueprints/`, [authentik](../infrastructure/authentik.md),
[profiles-and-access](../profiles-and-access.md). Terms text: `frontend/src/routes/legal/miconnect/`.
**The public face is `/legal/miconnect`, the ONE detailed copy** (the notice of `45-consent.yaml` is two
sentences and a link). **Only a MATERIAL change of the terms asks every account again**
(owner, [decisions](../decisions/owner-decisions-of-2026-11-27.md)): a minor revision moves the page's
`updated` date and not `acceptedVersion` (in force: `2026-11-30`). Canari's own privacy policy lists no
MiConnect client. Recipients: Canari, Sky, MiGallery, Le Cercle, the wiki Mino
([mino-access](../infrastructure/mino-access.md)), the Rootz association's MDE network console (members
of `acces-reseau` only) and the student office's "Jeu BDE" (`jeu-bde`).

### M1 - Single sign-on

**Purpose.** Authenticate members for the ecosystem's apps; decide who enters MiGallery and Le Cercle
after the free window (D43) and MinoWiki; sign members in to the Jeu BDE. **Subjects**: students, staff,
Maison des Eleves, alumni. **Basis**: 6.1.b (the terms stage records information, not consent; the
terms name the e-mail and `cotisant`, and the version in force names the Jeu BDE and the real e-mail it
receives). Source: [identity-sources](../infrastructure/identity-sources.md).

**Data held.**

- From the CAS: login (`prenom.nom`), name and, at enrolment, the school e-mail address. From the Alumni
  SSO (Alumnforce): the Alumni link (keyed on the alumni id `af_id`), the name, and at EVERY Alumni
  sign-in `cotisant` with its read date (`attributes.alumni`); for an account CREATED through Alumni, the
  username `alumni-<af_id>` and the Alumni e-mail (D46). Declared at enrolment: formation, promo, campus,
  affiliations (student, school staff, Maison des Eleves, alumni); `cgu_version`, `cgu_accepted_at`.
- **The Alumni duplicate merge (D48, D55)**: an admin merges a duplicate created through Alumni into
  the target account. The MARK `alumni_merge_into` (attributes of the duplicate: the target's uuid, the
  admin's Canari id, the date, the mode `auto` or `manual`, Canari's merge id and, for a MANUAL merge, the
  two names the admin saw, compared again at the sign-in) goes with the duplicate when MiConnect merges
  it at its next Alumni sign-in (only if the target holds a CAS link and, for an automatic merge, its
  name is the one Alumnforce asserts then; for a manual one both names are still the ones the admin saw);
  it is removed when the admin cancels, or cleared at a sign-in once its target no longer exists. An
  authentik Event `custom_alumni_merge` (both accounts' pks, uuids and OIDC subjects, the admin, the
  `af_id`, the mode, the merge id and the client's IP, its user the TARGET so it survives the duplicate's
  deletion, D57) or `custom_alumni_merge_refused` with the same address. The Event is PUSHED to Canari
  (`POST /api/hooks/miconnect/alumni-merge`, shared secret, D54; both uuids, the merge id and both
  subjects, nothing nominative).
- In Canari: `alumni_merges` (the admin's id, the duplicate's uuid and username, the target's uuid and
  Canari id, counts of what the duplicate held in Canari, dates, mode, for a manual merge the admin's
  written REASON - free text that may name the person -, both OIDC subjects, whether the push or the
  page's reading closed it); `alumni_duplicate_flags` (one row per duplicate the admins were told about:
  MiConnect uuid and dates found, resolved, announced, dismissed; no name; it tells the admins once and
  keeps a dismissed account from being flagged again); `alumni_duplicate_announcements` (social-service
  migration 188: uuid, flag date, notice date; no name; makes the notice once-only, deleted by the next
  notice once its flag is gone); the admins' bell rows (`post_notifications`, `admin_alumni_duplicate`:
  the batch's uuids, no name) kept on purpose - the bell's gate stops serving one once none of its
  duplicates waits, and it goes with the admin's erasure; `alumni_merge_site_jobs`: per sibling site
  (Sky, MiGallery, Le Cercle), the two subjects SENT in a signed token so that it moves the duplicate's
  account onto the target's, or erases it once the target is erased (D52-D54;
  [profiles-and-access](../profiles-and-access.md#the-work-packages-in-order)).
- **Sent to apps**: a SYNTHETIC e-mail `username@canari.emse.fr`, never the Alumni one, with two
  exceptions. (1) `school_mail`: the REAL school address, to Canari's production and dev providers ONLY,
  in the userinfo and never in the id_token, only for an account the CAS created (its `cas-emse` link
  names its username), on `etu.emse.fr` or `emse.fr` (`libs/contracts/mail-domains.json`), never the
  Alumni address, so that Canari can offer the school mailbox; Canari keeps its class only (C1). (2) The
  Jeu BDE (below). `cotisant` to NO app in a claim (MiConnect's own access policy). `alumni_linked` (a
  boolean) to Canari only. `signin_via_alumni` (a boolean: whether THIS sign-in came through the Alumni
  source, read from a marker authentik stamps on the browser session) to Canari's own providers only, in
  the userinfo and never in the id_token, STORED nowhere on the server (core-service writes it at debug
  level under a short account label; authentik logs that a session was stamped with no account named,
  M2) and kept on the device only until the passing leave it picks the last hop of (or the sign-out)
  removes it. To the MDE network console (`reseau`), only for members of `acces-reseau`: the hashed
  `sub`, name, first and last name, username and that one group name
  ([authentik](../infrastructure/authentik-applications.md#the-reseau-console-of-the-mde-network)). To
  the **Jeu BDE**, for EVERY account that signs in to it, authentik's default claims: the hashed `sub`,
  the REAL e-mail address (the CAS one, or the Alumni one for an Alumni-created account), name, username
  and the names of the account's direct MiConnect groups
  ([authentik](../infrastructure/authentik-applications.md#jeu-bde),
  `50-providers.yaml` `miconnect-jeu-bde`); only those who sign in are sent anything; what the game
  keeps is its operator's (the student office) to state, an open item (n) of
  [the register entry](../backlog.d/backups-retention-and-gdpr.md#p2---gdpr-compliance-the-open-items-of-the-register-2026-10-16).
- **Disclosures read, never stored**: Canari's admin page of Alumni duplicates (D48) shows Canari admins,
  for a duplicate and the one account it matches, the e-mail MiConnect holds for each and its last
  MiConnect sign-in, READ through the editor account at display, so an admin can tell two homonyms apart
  (declared in the privacy policy and the MiConnect terms); for a MANUAL merge (D55) the same two facts
  for EVERY eligible account an admin's name search finds (an active CAS person account, not a superuser,
  with no Alumni link and in no other open merge), only for a duplicate an Alumni sign-in created. Canari's
  core-service also READS the `cotisant` at a sign-in handoff to MiGallery or Le Cercle, through the
  read-only account `miconnect-canari-handoff-reader`, to answer the same gate, never stored
  ([sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)).

**Retention.** Life of the account; deleted on request. A `cotisant` read counts only within its
calendar year and is overwritten at the next Alumni sign-in. A closed merge trace until the target's
account is erased (found by its Canari id or MiConnect uuid); an OPEN one kept with the target, the
reason blanked, until an admin cancels it. At the target's erasure the site jobs a site settled are
deleted with the closed trace and the ones still owed become erasures of the duplicate's account (the
target's subject blanked), each deleted once done; the acting admin's id is blanked at that admin's
erasure. The merge Events, with their IP, follow authentik's event retention, kept on the target's
account and deleted with it (`gdpr_compliance`). An `alumni_duplicate_flags` row stops counting once the
merge is marked and is DELETED when the merge completes or either Canari account is erased (a flag a
cancelled merge names is not the target's and stays); **a DISMISSED flag survives either erasure**: it
holds a MiConnect uuid and a dismissal time only, and deleting it would put the account back in the
admins' queue. A flag whose duplicate was deleted at MiConnect without a Canari merge is resolved at the
next reading and keeps only that uuid, which names no one any more.

### M2 - Authentication logs

Purpose security. Authentik events and server access log (IP, time, application); same subjects; basis
6.1.f. **Policy 90 days max; no `event_retention` is set in the blueprints, so Authentik's default
applies (OPEN, to measure and set).**

### M3 - Release rollback copies

**Purpose.** Put MiConnect back as it was when a release's authentik upgrade fails. **Data**: a full
dump of the identity provider's database taken before each upgrade - **every MiConnect account: e-mails,
names, groups, password hashes**, and the rest of M1 and M2 - plus a byte copy of the stack's `.env`
(its secrets) and the dump's and compose's logs, in the runner account's dump directory on the shared
host (directory 0700, files 0600), one set per stack (production and the test instance); read only by
the release's own rollback. Basis 6.1.f (the service's integrity). **Retention: 3 copies per kind and 30
days at most** (owner), whichever comes first, expired by every release and a daily job from the date in
each file's name ([authentik](../infrastructure/authentik-release-deploy.md)); in no offsite copy.
Backups of the database proper: `authentik_db.sql.gz`, 14 days (register section 7); the terms' "quelques
semaines au plus" covers both bounds.

## 4. MiGallery (controller MiTV)

Public face of G1-G4: MiGallery's terms page (`/cgu`, repository `MiGallery`), whose face sections
describe the stored-template system (terms version 2026-11-01). Full analysis:
[dpia-migallery-faces](dpia-migallery-faces.md).

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| G1 | Accounts | sign-in, roles, album permissions | `users` (MiConnect sub, names, promo, formation, role, the legacy Immich person id `photos_id` - it holds Immich person-group ids that no longer exist, is still written by the admin link routes and read by the user API, by withdrawal and account deletion (which clear it, journal the person whose Immich name is to be cleared and anonymise the logs) and by the start-up backfill of `legacy` consent rows), sessions (7 days), favourites, album permissions | members | 6.1.b | life of the account |
| G2 | Event photographs | publish the association's photos to members | photographs (Immich, self-hosted) | **everyone photographed, members or not** | 6.1.f (to document) | **indefinite (OPEN: no retention set)** |
| G3 | Face recognition (option C, a stored-template design: [MiGallery face-matching-option-c](https://github.com/emse-students/MiGallery/blob/main/docs/wiki/face-matching-option-c.md)); deployed, Immich's own recognition is off and its faces, persons and embeddings are deleted | let a member find the photographs they appear in ("Mes photos") | **The face store** `data/faces.db`: one embedding per detected face of EVERY photograph (about 600,000), float16 512-d, sealed with AES-256-GCM under a server key, with its box. **Per consenting member**, in `migallery.db`: 1 to 15 sealed reference embeddings (`face_references`: a selfie, embedded in memory and never stored, gives the first; faces the member confirms or the matcher proved theirs add more; for a pre-existing link, up to 5 faces of their Immich person nearest its centroid, read once by the seed); up to 30 sealed negative examples (`face_negatives`: a face answered "Pas moi", used only to withhold lookalikes); the faces given to them (`face_matches`: `auto` at distance <= 0.5, shown without a question; `suggested` up to 0.62, shown on a confirmation screen; the member's answer); face crops cut on the server for the member alone; the consent record (`face_consents`: date, terms version, origin). No clustering, no person: the one-time seed groups the faces Immich had linked to a member in a working table and an in-memory centroid dropped at its end, only to compute that member's references. The model is Immich's machine-learning service (buffalo_l) over an internal network holding MiGallery and that service only | members who opted in (references, matches, crops, consent); **every person photographed, non-members included** (the face store) | 9.2.a explicit consent for members, recorded with the terms version (links made before the record: `legacy`, collected by another means - the owner must keep the proof); **no basis identified for non-members (OPEN)** - the owner went ahead pending the DPO's answer | References, negatives, matches, crops: until withdrawal or account deletion, which erase them synchronously in one transaction (crops right after its commit), with the ledger copies (`face_reference_ledger`, `face_match_ledger`, `face_avatar_ledger`, `face_rematch_pending`), the profile-photo pointer, the photo-access grants the member gave and the `photos_id` link (the audit log is anonymised on account deletion; MiGallery `face-erasure.ts`, `face-references.ts`). MiGallery's own backups keep a member's references until they rotate out (10 daily copies on the server, about 14 days offsite). The legacy clearing of a linked person's name and birth date stays in the erasure queue. The consent record is closed at withdrawal, deleted with the account. **The face store lasts as long as the photograph exists, is in no backup, and is not part of a member's withdrawal** (its rows carry no member); a photograph in Immich's trash keeps its templates until the trash is emptied, and a deleted one loses them once two Immich listings at least 20 hours apart have both missed it |
| G3a | Face reference ledger (face matching v3) | take back a rewrite of a member's face references: before a background selection pass replaces them, a copy is kept so an admin can undo the pass | per member: `face_reference_ledger` (the member's `face_references` rows copied verbatim - SEALED biometric templates under a key bound to the member and the model, with source, asset, face index and capture date; no image), `face_match_ledger` (pending matches: asset, face index, distance, band), `face_avatar_ledger` (profile-photo pointer). A first selfie is APPENDED to the latest snapshot; a selfie REPLACEMENT drops the snapshot; the next pass keeps a new one | members who opted in to face recognition | 9.2.a, the same consent as G3 (same templates) | **no clock**: a snapshot lives until the member's withdrawal, unlink, relink or account deletion (all through `eraseLocalFaceData`, plus the cascade on the account row), a selfie replacement, the undo (which consumes it), or the owner's purge of the whole ledger (which ends the undo window for everyone). **No automatic expiry: the snapshot of a member who does nothing stays until the owner runs that purge (OPEN: no retention period is set).** Source: MiGallery `src/lib/server/face-reference-ledger.ts`, `face-enrolment.ts`, `face-references.ts` |
| G4 | Audit log | traceability | `logs` (actor, event, target, IP) | members | 6.1.f | **no purge (OPEN)** |

**New-photos notice** (Canari row [C43](register-canari-mail-and-services.md)): for a member who turned
the `gallery` notification on in Canari, MiGallery sends Canari, per member, a count of new photos and a
count of photos to confirm (derived from face matching, but ONLY the count leaves MiGallery: no photo,
face data or embedding), and keeps on its own side a ledger of (member, asset) pairs already announced,
so no photo is announced twice; that ledger is erased with the member's withdrawal of face-recognition
consent and with account deletion. The transmission is 6.1.f (counts only, discarded by Canari on
receipt); the Canari push is 6.1.a.

**Recipients and backups.** Immich (self-hosted), MiConnect; avatars served to Canari, Sky, Portail-etu.
Google Fonts is loaded by the page (visitor IPs to Google - **OPEN**, to correct; listed in the DPIA).
The MiGallery database (`migallery.db`: accounts, references, matches, consents) has 10 daily copies on
its server and about 14 days offsite; Immich database dumps 14 on the host, 7 days offsite;
**`data/faces.db` is in no backup**.

## 5. Sky

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | Godparent tree | display the ICM parrainage tradition | `people` (names, promo, formation, role, e-mail, last login), `relationships`, `associations` | ICM students, **including people with no account entered by another student** | 6.1.b (account) / 6.1.f (tradition) | life of the entry; sessions 7 days; pending links expire |

Source: repository `Sky`, `database/schema.sql`, its `/confidentialite` page (controller Rootz, lists the
data, the bases and a section for people with no account). Backups 14 days.

## 6. Le Cercle and Portail-etu

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| L1 | Bar accounts and ledger | prepaid balance, till, stock, bar shifts | `users` (names, promo, formation, membership, balance), `ledger`, payment ids arriving from Canari, `sessions` (IP, UA) | members, bartenders, legacy accounts | 6.1.b; accounting 6.1.c | sessions 30 days after end; deletion anonymises and keeps the ledger |
| L2 | Leaderboards | the bar's tradition | names and consumption totals | members | 6.1.f (to document) | **who may read them is to be reviewed against minimisation (OPEN)** |
| P1 | Association showcase | publish the associations and their members | names, promo, role, photo (from Canari and MiGallery) | association members | 6.1.f, with an Art. 21 objection and a 30-day takedown | as long as the member is listed |

Le Cercle has **no privacy page** although its code refers to one (**OPEN**). Portail-etu documents its
basis in its own `docs/wiki/data-protection.md`; its legal notice still lacks the publication director
and the host (**OPEN**, owed by a human).

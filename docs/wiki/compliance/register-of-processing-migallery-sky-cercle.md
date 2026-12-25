# Register of processing: MiGallery, Sky, Le Cercle and Portail-etu (GDPR Art. 30)

Sections 4 to 6 of the [register of processing](register-of-processing.md), moved to their own page so the register
stays within the documentation budget. Same status, same conventions (**OPEN** items are gaps or
unverified facts, summarised in [section 9 of the register](register-of-processing.md#9-open-items-summary));
the controllers are in [section 1](register-of-processing.md#1-controllers). The Canari rows, which are the
source of the privacy policy, stay in the register itself.

## 4. MiGallery (controller MiTV)

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| G1 | Accounts | sign-in, roles, album permissions | `users` (MiConnect sub, names, promo, formation, role, the legacy linked Immich person id `photos_id` - read by the one-shot seed of the face store (lot A7); since lot A8 it holds Immich person-group ids that no longer exist; it is still written by the admin link routes and read by the user API, by withdrawal and account deletion (which clear it, journal the person whose Immich name is to be cleared and anonymise the logs) and by the start-up backfill of `legacy` consent rows), sessions (7 days), favourites, album permissions | members | 6.1.b | life of the account |
| G2 | Event photographs | publish the association's photos to members | photographs (Immich, self-hosted) | **everyone photographed, members or not** | 6.1.f (to document) | **indefinite (OPEN: no retention set)** |
| G3 | Face recognition (option C, a stored-template design: [MiGallery face-matching-option-c](https://github.com/emse-students/MiGallery/blob/main/docs/wiki/face-matching-option-c.md)). **Option C is deployed (MiGallery `v2.18.0`, 2026-11-01; its matching rules refined since, up to `v2.22.0`) and was seeded (2026-11-01: 172,612 assets, 600,003 faces, 312 members referenced); the A8 cutover ran on 2026-11-01**: Immich's recognition is off and its faces, persons and embeddings are deleted | let a member find the photographs they appear in ("Mes photos") | **the face store**, `data/faces.db`: one embedding per detected face of EVERY photograph (about 600,000), float16 512-d, sealed with AES-256-GCM under a server key, with its box; **per consenting member**, in `migallery.db`: 1 to 15 sealed reference embeddings (`face_references`: a selfie, embedded in memory and never stored, gives the first; faces the member confirms add more, and so do faces the matcher proved theirs, up to 15; for a link that existed before, up to 5 faces of their own Immich person nearest its centroid, read once by the seed), up to 30 sealed negative examples (`face_negatives`: a face the member answered "Pas moi" to, used only to withhold lookalikes from them), the faces given to them (`face_matches`: `auto` at a distance <= 0.5, shown without a question; `suggested` up to 0.62, shown on a confirmation screen; the member's confirm or reject answer), face crops cut on the server for the member alone, the consent record (`face_consents`: date, terms version, origin). No clustering, no person, save once: the one-time seed (lot A7) groups the faces Immich had already linked to a member, in a working table and an in-memory centroid dropped at its end, only to compute that member's references. The model is Immich's own machine-learning service (buffalo_l), reached over an internal network that holds MiGallery and that service only. Since lot A8 Immich holds no face, person or embedding of its own | members who opted in (references, matches, crops, consent); **every person photographed, non-members included** (the face store) | 9.2.a explicit consent for members, recorded with the terms version (links made before the record: `legacy`, collected by another means - the owner must keep the proof); **no basis identified for non-members (OPEN)** - the owner went ahead on 2026-10-31 pending the DPO's answer | references, negative examples, matches, crops: until withdrawal or account deletion, which erase them synchronously, in one transaction (the crops right after its commit), together with the ledger copies (`face_reference_ledger`, `face_match_ledger`, `face_avatar_ledger`, `face_rematch_pending`), the profile-photo pointer, the photo-access grants the member gave and the `photos_id` link (the audit log is anonymised on account deletion; MiGallery `face-erasure.ts:97-122` and `:251-258`, `face-references.ts:135-146`); MiGallery's own backups keep a member's references until they rotate out (10 daily copies on the server, about 14 days offsite); the legacy clearing of a linked person's name and birth date stays in the erasure queue (`face-erasure.ts:363`); the consent record: closed at withdrawal, deleted with the account; **the face store: as long as the photograph exists, in no backup, and not part of a member's withdrawal** (its rows carry no member); a photograph in Immich's trash still exists and keeps its templates until the trash is emptied, and a deleted one loses them once two listings of Immich at least 20 hours apart have both missed it; Immich's faces, persons and embeddings: deleted on 2026-11-01 by lot A8, an encrypted copy of exactly what was deleted kept until 2026-12-01, then deleted; Immich's nightly dumps from before it leave the offsite copy on 2026-11-09 and the host on 2026-11-15 |
| G3a | Face reference ledger (MiGallery `v2.22.0`, face matching v3) | take back a rewrite of a member's face references: before a background selection pass replaces them, MiGallery keeps a copy, so an admin can undo the pass | per member: `face_reference_ledger` (the member's `face_references` rows copied verbatim - SEALED biometric templates, encrypted under a key bound to the member and the model, with their source, asset, face index and capture date; no image), `face_match_ledger` (their pending face matches: asset, face index, distance, band) and `face_avatar_ledger` (their profile-photo pointer). A first selfie is APPENDED to the member's latest snapshot; a selfie REPLACEMENT drops the snapshot; the next pass keeps a new one | members who opted in to face recognition | 9.2.a, the same explicit consent as G3 (it holds copies of the same templates) | **no clock**: a snapshot lives until one of these - the member's withdrawal, unlink, relink or account deletion (all through `eraseLocalFaceData`, plus the cascade on the account row); a selfie replacement; the undo, which consumes it; or the owner's purge of the whole ledger, which ends the undo window for everyone. **No automatic expiry: a snapshot of a member who does nothing stays until the owner runs that purge (OPEN: no retention period is set)**. Source: MiGallery `src/lib/server/face-reference-ledger.ts`, `face-enrolment.ts`, `face-references.ts`. |
| G4 | Audit log | traceability | `logs` (actor, event, target, IP) | members | 6.1.f | **no purge (OPEN)** |

**MiGallery's new-photos notice** (Canari row [C43](#2-canari)): for a member who turned the `gallery` notification on in Canari, MiGallery sends Canari, per member, a count of new photos and a count of photos to confirm (the second derives from face matching, but ONLY the count leaves MiGallery: no photo, no face data, no embedding), and keeps on its own side a ledger of (member, asset) pairs already announced, so no photo is announced twice; that ledger is erased with the member's withdrawal of face-recognition consent and with account deletion. The transmission is 6.1.f (counts only, discarded by Canari on receipt); the Canari push is 6.1.a. Full analysis: [dpia-migallery-faces](dpia-migallery-faces.md). Recipients: Immich (self-hosted),
MiConnect; avatars served to Canari, Sky, Portail-etu. Google Fonts is loaded by the page (visitor
IPs to Google - **OPEN**). Backups: the MiGallery database (`migallery.db`: accounts, references,
matches, consents) 10 daily copies on its server and about 14 days offsite, Immich database dumps
14 on the host, 7 days offsite; **`data/faces.db` is in no backup**. MiGallery's terms page (`/cgu`,
repository
`MiGallery`) is the public face of rows G1-G4: its face sections describing the current
stored-template
system are deployed (lot A9, in `v2.18.0`; terms version 2026-11-01, which names no former design
and no cutover); Google Fonts is still to correct (**OPEN**, listed
in the DPIA).

## 5. Sky

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | Godparent tree | display the ICM parrainage tradition | `people` (names, promo, formation, role, e-mail, last login), `relationships`, `associations` | ICM students, **including people with no account entered by another student** | 6.1.b (account) / 6.1.f (tradition) | life of the entry; sessions 7 days; pending links expire |

Source: repository `Sky`, `database/schema.sql`, its `/confidentialite` page (controller Rootz,
already lists the data, the bases, and a section for people with no account). Backups 14 days.

## 6. Le Cercle and Portail-etu

| # | Processing | Purpose | Data | Subjects | Basis | Retention |
| --- | --- | --- | --- | --- | --- | --- |
| L1 | Bar accounts and ledger | prepaid balance, till, stock, bar shifts | `users` (names, promo, formation, membership, balance), `ledger`, payment ids arriving from Canari, `sessions` (IP, UA) | members, bartenders, legacy accounts | 6.1.b; accounting 6.1.c | sessions 30 days after end; deletion anonymises and keeps the ledger |
| L2 | Leaderboards | the bar's tradition | names and consumption totals | members | 6.1.f (to document) | **who may read them is to be reviewed against minimisation (OPEN)** |
| P1 | Association showcase | publish the associations and their members | names, promo, role, photo (from Canari and MiGallery) | association members | 6.1.f, with an Art. 21 objection and a 30-day takedown | as long as the member is listed |

Le Cercle has **no privacy page** although its code refers to one (**OPEN**). Portail-etu documents
its basis in its own `docs/wiki/data-protection.md`; its legal notice still lacks the publication
director and the host (**OPEN**, owed by a human).


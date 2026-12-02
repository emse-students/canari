## The owner's decision of 2026-12-02 - an institution manages its own members

Recorded so the question is not asked again. Item 1 is the owner's, relayed from the people who use
Canari. Items 2-8 are the lead's readings of it, taken under the absence rule after an adversarial
review of the first draft. Each is reversible: a code change, with no data written. The mechanism is in
[association-permissions](../association-permissions.md#an-institution-manages-its-own-members-owner-2026-12-02).

1. **An institution manages its own members, as an association does** (owner, 2026-12-02,
   verbatim: *"Quelques retours qu'on me fait : les institutions devraient pouvoir se gérer
   elle-même au niveau de leurs membres, commes les associations."*). This REPLACES the rule of
   2026-11-02 (D20 as amended that day), under which an institution's members were the platform
   admin's alone and none of them could be handed `MANAGE_MEMBERS`. Its own `MANAGE_MEMBERS`
   holders now add, rename, re-right and remove its members. They use the same roster editor, the
   same three server writers and the same rules as an association's bureau: the grant ceiling, the
   last-manager guard and the "Quitter" button. Charter principle **5, "Une communaute, pas une
   audience"** ([principes](../../principes.md)): the School and the ME run their own place, as the
   associations run theirs. The moderation principle of 2026-11-15 says the same, "Chaque lieu se
   regule seul"
   ([moderation-authority](../moderation-authority.md#the-principle---chaque-lieu-se-regule-seul-owner-2026-11-15)).
2. **Nothing above the institution changes** (lead). No BDE ever manages it: `holdsBdeFlagOverSql`
   never holds over an institution. So the only tiers are its own rows and the platform admin.
   Creating, deleting and placing an institution, and writing its audience, stay the platform
   admin's.
3. **The BDE-only flags stay the platform admin's on an institution** (lead, after the review).
   `VALIDATE_EVENTS`, `MODERATE` and `MANAGE_ASSO` (`INSTITUTION_PLATFORM_ADMIN_FLAGS`) are granted,
   revoked, and taken away by removing their holder, by the platform admin ALONE. This holds even
   for a manager who holds them, and for a holder's own row: a holder parts with one only by
   leaving the institution (the "Quitter" button) or by erasing its account, never by a PATCH of
   its own rights. That is the simpler rule (one refusal, no self-write exception), and the platform
   admin removes the flag on request. The typed 403 is `INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY`; the
   roster draws no remove button on a member holding a right the viewer cannot grant. On an
   institution that governs a space, `VALIDATE_EVENTS` reaches the agenda of every association
   whose events target that space (`holdsBdeAgendaRightOverSql`), which goes beyond the institution
   itself. So such a right never spreads by the institution's own hand, and its seat is always the
   platform admin's act. The client draws no box for those three flags to an institution's manager.
4. **The red line holds: an institution never moderates students** (lead, checked against the
   code). Managing a member list is not moderation.
   - **`MODERATE` on an institution** moderates the institution's OWN content only, never a person
     ([decisions 3 and 4 of 2026-11-15](../moderation-authority.md#the-decisions-of-2026-11-15-owner),
     unchanged).
   - **`VALIDATE_EVENTS` on an institution that governs a space** validates the agenda of that
     space. This is the owner's D3 ("Admin ou institution": a formation with no BDE is validated by
     the platform admin, or by an institution the admin places it under), and the events grid lists
     agenda validation apart from moderation (AV, not BM). So the gap a reviewer named,
     `holdsBdeAgendaRightOverSql` not asking `governorIsAnAssociationSql`, is D3 as decided, not a
     breach. No backlog entry is opened for it.
   - **Its reach today**: measured 2026-12-02, no space is governed by an institution, on production
     or on dev (item 6). Item 3 keeps the seat of that right with the platform admin.
5. **Archiving an institution stays the platform admin's** (lead, after the review).
   `MANAGE_MEMBERS` carries the `archived` field on every other kind. On an institution its holders
   no longer stand for "placed by the platform admin", so `archived` is in
   `INSTITUTION_PLATFORM_ADMIN_FIELDS`: a typed 403 `ASSOCIATION_FIELD_PLATFORM_ADMIN_ONLY` for
   anyone else, and the `danger` section does not open on `MANAGE_MEMBERS` for an institution. This
   is the same rule as its creation, deletion and audience.
6. **What deploy changes, measured read-only on 2026-12-02** (aggregates only; the slugs are the
   institutions' public names).

   | | Production | Dev |
   | --- | --- | --- |
   | Institutions | 5 | 2 |
   | Spaces governed by an institution | 0 | 0 |
   | Institution rows holding `MANAGE_MEMBERS` | 6, in 4 institutions | 1 (a test fixture) |
   | Institution rows holding a BDE-only flag | 0 | 1 (the same test fixture) |

   - **Production `MANAGE_MEMBERS` rows**: 6 rows in 4 of the 5 institutions. These are rows
     written before the rule of 2026-11-02, which never rewrote existing rows. **Those 6 managers
     can manage their institution's roster as soon as this ships**, under the ceiling. That is the
     owner's decision applied to the people the platform admin had already seated.
   - **The one institution with no manager** gets its first one from the platform admin's roster
     editor, once.
   - **No migration and no backfill.**
7. **Principle 1, "Vos messages sont a vous", and the posts a student let an institution carry**
   (lead).
   - **The fact**: a student may accept an institution's request to carry a personal post
     ([D38b amended](../profiles-and-access.md#d38b-amended---every-kind-may-ask-and-an-institutions-request-shows-its-audience-owner-2026-11-02)).
     Its readership then follows the institution's LIVE membership. Since this decision, the
     institution's own managers write that membership.
   - **Why that is acceptable**:
     - It is exactly an association's case today.
     - The consent is given to the institution as a body, with a screen that shows its audience,
       never to a fixed list of people.
     - The author may withdraw at any time.
     - It concerns posts the student chose to make readable, never an end-to-end-encrypted message,
       which principle 1 protects and no membership opens.
     - Every member write a non-admin makes on an institution is traced at INFO (item 8).
8. **`POST_AS_ASSO` may now be handed out by an institution's managers** (lead, stated
   explicitly). Only a manager holding it can hand it on, and a holder speaks in the institution's
   name, as an association's bureau does. The platform admin keeps recourse. **A report on a post
   made in an institution's name is answered by the platform admin alone**: the institution's
   `MODERATE` holders could answer it too, but only the platform admin seats that flag there
   (item 3) and none is seated today (item 6). The reading owed counts the institution rows holding
   `POST_AS_ASSO` before and after the deploy. Traceability:
   - **Now**: every non-admin write on an institution's member logs, at INFO, the association and
     the flags added and removed, never a user (`logInstitutionMemberWrite`).
   - **Later**: when the moderation journal (PR #4386) covers member writes, that line becomes its
     source. Until then the log line is the trace, and it does not wait for the journal.

# Register of processing - Canari: moderation, journals, suspension, the VSS scheme, the dev estate (C12, C15, C37, C38, C39, C42, C44, C47)

Part of the [Art. 30 register](register-of-processing.md). Data subjects: members; for C42, any person
who files a report.

| # | Processing | Purpose | Data | Basis | Retention | Source |
| --- | --- | --- | --- | --- | --- | --- |
| C12 | Reports, blocks, moderation | enforce the terms of use | `content_reports`, `user_blocks`, `user_moderation`; the journal of every act is C37. **`bio_erasures`** (core-service migration 035): when the platform admin or a BDE moderator of the person's spaces erases a bio, the ERASED TEXT, the actor's id and role, the required reason and the time, kept so a wrongful erasure can be put back | 6.1.f | handled reports 90 days after handling; pending kept. **`bio_erasures`: the erased text 90 days then blanked (`BioErasureRetentionService`); the accountability row (actor, role, reason, date) as long as the target's account, deleted with it (`bio_erasures_target`); the actor's id blanked to `[deleted]` at the actor's erasure (`bio_erasures_actor`)**. Public face: `/legal/privacy`, "Signalements, blocages et modération" and its retention table | [moderation-and-blocking](../moderation-and-blocking.md) |
| C15 | Pre-release (dev) estate | test a version before it ships | **no production row** (owner): a generated fictional seed, plus the accounts testers create by signing in and what they post there; the copy of production is deleted from the code and from dev (measured: no account older than the seed's) | 6.1.f | until the next reset | [dev-environment](../infrastructure/dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production) |
| C47 | A community's own moderation journal (owner, 2026-12-06 and 2026-12-25; charter 1 and 5; migration 257) | let the moderators of one community see who cleared a member's nickname or removed a message, so a community's authority is used in front of its peers | the table of C37 (`moderation_journal`), rows with `actedAs = 'community'`: the act (`nickname_cleared`, `community_message_removed`), the community's id, the ACTOR's id, the target kind and id (a person, or a message with its salon id), the time. No community name, person name, reason or message text (the message is a ciphertext and gone). Read through `GET /api/channels/workspaces/:workspaceId/moderation-journal` by the community's CURRENT moderators only, re-read at every request; never served by the global journal, not even to the platform admin | 6.1.f | **90 days after the act** (`purgeModerationJournal`, `HANDLED_MODERATION_RECORD_DAYS`, the same purge as C37), also for a deleted community's rows; the account's erasure anonymises `actorId` like every journal row. Public face: `/legal/privacy`, "Signalements, blocages et modération" | [community-moderation-journal](../community-moderation-journal.md) |
| C37 | The moderation journal (owner, decision 13, "visible des pairs"; charter 5, community: visibility rather than walls; migration 195) | let the moderators of one place, its bureau and the platform admins see who took which moderation act, so an authority is used in front of its peers | `moderation_journal` (social-service), one row per act, written in the act's transaction: the act, the capacity (`platform`, `moderator`, `bureau`, `author`), the target (a post, comment, live, chat line, person, report or game score, by id), the place (association, place author, publisher), the ACTOR's id, the reason when given, the time. A moderation read of unpublished content is one row per actor and target. The bio erasure is not written twice: the journal's read shows `bio_erasures` (C12). Read through `GET /api/moderation/journal`, scoped per place (`journalVisibleSql`): never shown to the person whose account, post or live was acted on (a comment's author and a chat line's writer are not stored; the row names the post or live, which its author does not read); the person behind a post or comment is never named. **What the person acted on DOES receive is a notice written from the row (C14): the place and the reason, never the actor** | 6.1.f | **90 days after the act**, the reports' policy (`purgeModerationJournal`, Sunday 04:35, `HANDLED_MODERATION_RECORD_DAYS`); the account's erasure anonymises `actorId` to `[deleted]:<row id>` (`moderation_journal_actor`), `placeAuthorId` to `[deleted]` and a person target's `targetId` to `[deleted]`. Public face: `/legal/privacy`, "Signalements, blocages et modération" | [moderation-and-blocking](../moderation-and-blocking.md#the-moderation-journal-decision-13) |
| C38 | The journal of platform-admin grants and removals (owner, decision 3; charter 5) | a durable trace of who gave or took the platform-admin right from whom, so the most powerful role is never changed unseen | `admin_flag_changes` (core-service migration 043), one row per change, written in the SAME transaction as the `users.admin` update: the ACTOR's id (a global admin), the TARGET's id, `granted` or `removed`, the time. No name, reason, session or device. Read through `GET /api/users/admin/flag-journal` and listed on `/admin/users`: **global admins only**; never shown to the person concerned beyond the effect itself | 6.1.f | the life of the TARGET's account: the erasure deletes the rows about the person (`admin_flag_changes`) and anonymises `actorId` to `[deleted]` where they acted (`admin_flag_changes_actor`); no other expiry | [admin](../frontend/modules/admin.md#user-management) |
| C39 | The journal of platform setting changes | a durable, datable and attributable trace of who moved a platform setting (a kill switch, the minimum client version, a retention duration), which a log line cannot give because it is lost at a deploy | `platform_config_changes` (core-service migration 045), one row per changed field, written in the SAME transaction as the `platform_config` update: the ACTOR's id (a global admin), the field, the old and new value, the time. No name, reason, session or device. Read through `GET /api/users/admin/platform/journal` and listed on `/admin/platform`: **global admins only** | 6.1.f | the life of the ACTOR's account: its erasure anonymises `actorId` to `[deleted]` (`platform_config_changes_actor`) and keeps the row, which is about the platform and not the person; no other expiry | [admin](../frontend/modules/admin.md#settings-history) |
| C44 | The suspension of an account by a platform admin (charter 1, 2, 3, 5; [account-suspension](../services/account-suspension.md)) | refuse a sign-in, a refresh and every request of an account a platform admin suspended for a written reason the person reads, and keep a durable trace of who suspended or lifted whom | `users."suspendedAt"` and `"suspensionReason"` (core-service migration 051): the time and reason text, cleared by a lift; the journal `account_suspensions` (migration 051), one row per suspension or lift, written in the SAME transaction as the column: the ACTOR's id (a global admin), the TARGET's id, `suspended` or `lifted`, the reason (a suspension's), the time. The person is shown the date and reason; no message, key, device or conversation is read or changed, and the others in a conversation are shown nothing. Read through `GET /api/users/admin/people/:id/suspension`: **global admins only** | 6.1.f | the life of the TARGET's account: the column is cleared by a lift; the erasure deletes the rows about the person (`account_suspensions`) and anonymises `actorId` to `[deleted]` where they acted (`account_suspensions_actor`); no other expiry | `apps/core-service/src/users/account-suspension.service.ts` |

## C42 - The VSS reporting scheme

Behind the server switch `VSS_ENABLED` (ON in production, no scheme until an administrator creates one).
The policy's paragraph is section 2, "Signalement de violences sexistes et sexuelles". Basis: **to be
fixed with the scheme's controller before it opens**. Sources: [vss-reporting](../vss-reporting.md),
[security model](../vss-security-model.md).

**Purpose.** Let a person report sexist or sexual violence, harassment or discrimination to the
scheme's named referents, anonymously or not, and talk with them.

**Data** (social-service). Read by the referents the person kept, and by nobody at Canari.

- `vss_dossiers`, `vss_dossier_entries`, `vss_dossier_readers` (migration 222): the report and the
  conversation as CIPHERTEXT Canari cannot open, the week of each entry, its size class, which referent
  devices read it, the accounts of the referents the person excluded, a locator and the hash of a token.
  No account, address or finer time for an anonymous person; our nginx keeps no line of these requests
  and the routes answer on the canonical name only. The shared host's reverse proxy, managed by the
  school, still writes its access line (address, time, path) for them: an exemption is owed before the
  first real scheme ([backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
- `vss_dossier_blobs` (migration 233): attachments as ciphertext in padded equal-size chunks, with a
  random file id, chunk count and index and the week; no name, type or key (inside the sealed report); at
  most five files per dossier; deleted with the dossier (cascade).
- `vss_dossier_notes` (migration 234): the referents' private notes, a second signed and encrypted log
  sealed to the referents only, never served to the person, no time at all; deleted with the dossier.
- `vss_dispositifs`, `vss_chain_entries`, `vss_documents`: the scheme, the signed list of its referents
  by opaque account id, its form.
- `vss_dossiers` also keeps, by week only, the dossier's state, closure week, destruction week,
  erase-due week and whether the one neutral reminder was sent (migration 237).
- A destroyed dossier leaves a TOMBSTONE (`vss_dossier_tombstones`, `vss_dossier_tombstone_devices`,
  migration 237): its opaque id, the week of destruction and one row per referent device that has not
  confirmed forgetting its copy, no content; deleted when the last device confirmed or left the chain.
  A referent device the person removed from a dossier gets the same kind of notice
  (`vss_dossier_revocations`: opaque id and device, no content), deleted when the device confirms.
- `vss_pairing_owners`, `vss_pairing_messages` (migration 245): while a referent adds a PC, an address
  derived from a secret the server never sees, the referent's account id, an expiry truncated to the
  minute and a few opaque ciphertexts it cannot open, about ten minutes, deleted together on the PC's
  acknowledgement or at expiry, and at account erasure; no access line.

**Retention.**

- **Five years after closure OR WITHDRAWAL by default** (a withdrawn dossier is never closed), then
  destroyed by the machine from the dossier's durable state alone; each scheme may set another number
  (1 to 30 years) in its signed document, and the referents may only extend a dossier, by an entry
  recorded in it (a shorter closure is refused). A dossier left received is kept (one reminder to the
  root).
- An erase the person asks for takes effect after 14 days by default (1 to 365, per scheme),
  cancellable until then. It reaches the live database only: the nightly backups keep the row for their
  own 14-day rotation, and a PDF already exported stays on the referent's phone.
- An export to PDF needs the person's consent (one consent, one export) and is built on the referent's
  phone; nothing of it goes through the server.
- At a referent's account deletion the scheme's row is anonymised; the signed list, like a dossier that
  excludes them, keeps their opaque id, since changing an entry would void every later one.

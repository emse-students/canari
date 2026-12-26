# A community's own moderation journal (built 2026-12-27, migration 257)

> Charter: principle 5 (a community decides for itself) and principle 1 (your messages are yours: a
> former moderator keeps no window on the community). Decided by the owner on 2026-12-06 (a journal per
> community), 2026-12-25 and 2026-12-26 (readers and retention,
> [decision](decisions/2026-12-25/community-moderation-journal-readers-and-retention.md)).
> Sits beside the peers' journal of [moderation-and-blocking](moderation-and-blocking.md#the-moderation-journal-decision-13)
> and shares its table, its writer and its purge.

## What is journaled

A community moderator's two acts, each written by `journalModerationAct` (`moderation/moderation-journal.ts`)
in the act's OWN transaction, so an act that rolls back leaves no row:

| Act | Where | When |
| --- | --- | --- |
| `nickname_cleared` | `CommunityNicknamesService.set` | a moderator clears ANOTHER member's nickname, and the write really cleared one (a row updated that held a name). A set, a member clearing their own name and a moderator clearing their own are not moderation acts. |
| `community_message_removed` | `ChannelService.deleteChannelMessage` | a moderator removes a message that is not theirs. An author's own delete writes nothing, nor does a delete that found the row already gone. |

The platform admin's clear of a reported nickname stays what it was: a `platform` row of the global
journal. A community moderator's pin and poll closing are not journaled (decided: clears and removals).

## What a row holds: ids and kinds, never names

The server holds no community name in clear (the sealed-state chantier) and communities are autonomous,
linked to no association ([decision](decisions/2026-12-24/communities-are-autonomous.md)). A row is
`actedAs = 'community'`, `placeCommunityId` (the community id), the act, the actor id, the target kind
(`user` or `community_message`) and id, and for a message its salon id as `parentId`. No community name,
no person's name, no reason, no message text (the message is a ciphertext, and gone). The client names
people from its own profile and nickname state. Migration 257 widens the three CHECKs of 195, adds the
nullable `placeCommunityId`, a partial index on it, and a CHECK that a `community` row always names its
community. Additive; rollback in the file's header.

## Who reads it: the CURRENT moderators of that community

- One door: `GET /api/channels/workspaces/:workspaceId/moderation-journal` (`CommunityJournalService`),
  which re-reads the moderator grant from the role rows at EVERY request (`memberCanModerate`), exactly
  as the community's other moderator routes do. A member who does not moderate gets
  `403 JOURNAL_REQUIRES_MODERATION`, a stranger `403 NOT_A_COMMUNITY_MEMBER`, both logged at warn.
- **A former moderator loses it at once, even for his own lines**: the scope is the moderator set at the
  read, never copied onto a row, and the query has no "my own acts" clause.
- The global journal (`GET /api/moderation/journal`) NEVER serves a community row, to its actor, to a
  BDE moderator or to the platform admin (`readJournal` filters `actedAs <> 'community'`): the community's
  autonomy holds against the platform admin too.
- No bell notice is written for these acts (neither is in `NOTICE_ACTIONS`, which `noticeFromJournal` reads):
  the notice names a place (a BDE, an institution, the platform) and a community is none.

## Retention

90 days, ONE number for every journal row (`HANDLED_MODERATION_RECORD_DAYS`): the weekly
`purgeModerationJournal` deletes by `createdAt`, and the read stops at the same window so a row the purge
has not reached yet is not served. A deleted community's journal rows are NOT removed with it: they are unreadable (no
moderator is left) and expire with the same 90-day purge. The account erasure anonymises the actor id like every journal row.

## Rolling deploy

Migration 257 runs before the new image replaces the old one; for that short window the old
`readJournal` has no community filter, so a community row (ids only) could show in the global journal.
Accepted: no community row exists before the new image writes the first one.

## Screen

Community salon side panel, members list: a "Journal de modération" button shown to the viewer when the
server's `viewerCanModerate` is true, opening `CommunityModerationJournal.svelte` (read afresh at each
opening, newest first, 50 per page, read-only). A 403 is the designed answer for a former moderator: it
renders a refusal line and no warning; a real failure warns, and a failed "load more" keeps the rows. The strings are Paraglide `community_journal_*`.

## Proof

- `moderation-journal.spec.ts`: a community entry is one INSERT carrying the community id and no notice;
  a capacity/community mismatch is refused; the community read keys on the community and the window with
  no actor clause; the global read excludes community rows for an admin and for a peer.
- `community-journal.integration.spec.ts` (PostgreSQL, gated on `SOCIAL_IT_DATABASE_URL`): both acts write
  their row; the author's own delete, a set, an own clear write none; co-moderators read, a member and
  another community's moderator do not; a moderator who loses the role is refused, his own lines
  included; the global read serves nothing; the 90-day window; migration 257 applies twice.
- `CommunityModerationJournal.svelte.test.ts`: the wording, an empty journal, a refusal, a second page.

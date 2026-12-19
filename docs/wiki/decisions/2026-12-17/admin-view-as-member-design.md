# "Voir en tant que": the design, and the one thing it needs from the owner (2026-12-17)

**Status: BUILT 2026-12-19, and the journal below is REFUSED by the owner: the tool leaves no trace ([decision](../2026-12-19/admin-view-as-no-trace.md)). What follows is the original design.** The entry asked for a test tool with no trace (owner, 2026-11-19: *"Aucune
trace, c'est juste un outil de tests"*). The lead's brief of 2026-12-17 asks the opposite on one point: the tool
must be **journaled** (charter principle 1, *vos messages sont a vous*). Reversing a recorded owner decision is
not a reversible choice a worker may take, so nothing is built until the owner confirms the journal (parked in
[open-questions](../../open-questions.md)). Everything else below holds either way.

## What it is, and the walls

A platform admin picks a member and reads **the feeds as that member's audience model draws them**, to check
`apps/social-service/src/spaces/reader-spaces.ts` on real data.

1. **Feeds and posts only**: the Campus feed and its tabs, CanaReels, the institutions' feeds. **Never a message,
   never anything end-to-end encrypted, never a notification list, a draft, a block, a follow, a setting, a
   session, a device, a mail.** The endpoint is in social-service, which holds none of the encrypted state; there
   is no route from it to chat-delivery or the media keys, and none is added.
2. **Read-only, never as the member**: no reaction, comment, vote, seen mark, view count, presence or
   last-activity write is made for the member, and none is made for the admin on that content either. The page
   draws the posts without their action bar. The request is a `GET`; a spec asserts that the whole read path
   issues no `INSERT`, `UPDATE` or `DELETE` (a recording data source that fails the test on any).
3. **The ONE implementation**: the server computes the feed through the same function the member's own feed
   calls, with an explicit `asUserId` taken from the query, behind `GlobalAdminGuard`. The reading user's
   identity (`x-user-id`) never selects the subject, and the subject never reaches the function through a header
   a client can set. Tests: a non-admin is refused; the admin's page equals the member's own page for the same
   cursor; nothing is written on the member's behalf.
4. **Not a log-in**: no token, cookie or session is minted for the member; the answer is the posts the member's
   audience would list, nothing else of theirs.

## The journal (what needs the owner's yes)

One row per **reading session**, not per page: `view_as_journal` (social-service, additive, migration **224**,
classified with `migration-class.mjs`): the admin's id, the subject's id, the surface (`campus`, `reels`,
`institution`), the time of the first page; later pages of the same cursor chain are not rows. No content, no
post id. Written in the same transaction as the first page's read, so a row exists exactly when a feed was read.

- **Who reads it**: the platform admins, beside the admin-flag journal (register C38 is the model), newest first.
  **The member is NOT notified** (the owner's "pas de notification" stands: this is a test tool, a notification
  would make it a message). The journal is the accountability, not an alert.
- **Why this is principle 1 and not paperwork**: the tool opens a member's audience to one person. The power is
  small (it shows what the member's own feed shows), so a journal costs nothing in use and keeps the next admin
  from using it as a way to watch a person.
- **Retention**: 90 days, the moderation journal's policy; the erasure of an account deletes the rows about it
  and anonymises `actorId` on the rows where it acted. A register row (next free `C` number) is added WITH the
  migration, and the privacy policy's "Signalements, blocages et moderation" section says it.

## UI

A "Voir en tant que" button on the person page's Moderation tab (and nowhere a member can see). It opens the feed
screens with a fixed banner naming the person and "lecture seule"; leaving the banner leaves the mode. Paraglide
on the first draft.

## Closed when

Read on the web by an admin against two test accounts of different campuses and formations whose feeds differ as
the model says, and the journal shows exactly the two readings.

## What the owner must answer

*Do you confirm that the tool writes a journal row (admin, member, surface, time; no content; the member is not
told), reversing "aucune trace"?* The recommended answer is yes. If it is no, the lead's wall (journaled) cannot
hold and the tool should not be built.

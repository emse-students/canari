# Owner decision of 2026-12-25: who reads a community's moderation journal, and for how long

> Charter: principle 5 (community: people decide for themselves) and principle 1 (your messages are yours:
> a former moderator keeps no window on the community).

The journal of a community's own moderation (nickname clears, message removals) was decided on 2026-12-06
([open-questions](../../open-questions.md#is-a-communitys-own-moderation-journaled---decided-owner-2026-12-06)).
Two points were left open and are now answered, each by the recommended option:

1. **Readers: the community's CURRENT moderators only.** A moderator who loses the role loses read access,
   even to the lines of their own acts. The scope is read from the community's moderator set at the read, never
   copied onto the row.
2. **Retention: 90 days**, by the same weekly purge as the spaces journal (`purgeModerationJournal`,
   `HANDLED_MODERATION_RECORD_DAYS`, [moderation-and-blocking](../../moderation-and-blocking.md#the-moderation-journal-decision-13)).

Build (migration 257 - 251 was taken by another change; built 2026-12-27, [the page](../../community-moderation-journal.md)): widen the journal's CHECKs with a community place
kind and its acts, add the place column, extend `journalVisibleSql` with a fourth peer set (the community's
current moderators), and write the row in the act's own transaction through `journalModerationAct`. Planned in
[the entry](../../backlog.d/social-spaces-audience-and-communities.md).

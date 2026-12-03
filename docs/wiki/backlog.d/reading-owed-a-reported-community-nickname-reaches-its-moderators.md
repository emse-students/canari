## P2 - Reading owed - the reported nicknames of a community, from a moderator's phone and from the admin queue

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built ([moderation-and-blocking](../moderation-and-blocking.md#community-nickname-reports), decision 6 of
[moderation-authority](../moderation-authority.md)): in a community's "Modifier les pseudos", a moderator
reads a "Pseudos signalés" section (the reported version's text, a clear control, a dismiss control); the
platform admin's reports queue clears a reported nickname with "Effacer le pseudo"; a muted account is refused
when it names a member. Read on dev with three accounts (a community moderator, a member, a platform admin),
then once on a phone on a pre-release:

1. The member reports a nickname set by the moderator: the moderator sees it listed, the member does not see
   the section. Clearing it removes it from the list and the report leaves the admin queue's pending tab.
2. A second report, dismissed from the section, disappears and is shown as dismissed in the admin queue.
3. As the platform admin, clear a reported nickname from the queue: it is gone in the community's list.
4. Mute the moderator (admin queue): naming a member now says "Ton compte est restreint ...", while clearing the
   moderator's own nickname still works.
5. A moderator never sees, nor can dismiss, a report about their own nickname or one they set: a second
   moderator sees it, and the admin queue holds it.

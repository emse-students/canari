## P2 - Reading owed - The reported nicknames of a community, from a moderator's phone and from the admin queue

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: 3 accounts + a second moderator M2 (made for the reading, restored after)
reading-procedure: Web half PASSED 2026-12-12 ([verdicts](../device-readings-1-10-1-web-alpha6.md)). Left: repeat on the Mi 9T; PASS = same section, no horizontal overflow.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone repeat is dropped (a web section); the Mi 9T repeat stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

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

**2026-12-02, `1.8.5-alpha.3`, web seats on dev ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): items 1 to 5 PASS by the API and the rules, the section's own screen and the phone not read.** Read in a test community with a second moderator made for the reading (restored after). **A moderator who SET the nickname is never told of its report** (the shipped rule of 2026-11-30: the first line of item 1 above, "the moderator sees it", holds only for ANOTHER moderator); the second moderator listed both reports, the member and the reported person got `NICKNAME_REQUIRES_MODERATION`. Clearing the nickname by that moderator reviewed the pending reports in the admin queue; a dismissal read "dismissed" there; the platform admin's `Effacer le pseudo` cleared a reported nickname and the community list showed it empty; a muted moderator naming a member got `NICKNAME_ACTOR_MUTED` ("Ton compte est restreint ...") while clearing their own nickname still worked. The wording of item 1 is stale; read the wiki's rule. **Left:** the "Pseudos signales" section of "Modifier les pseudos" drawn on a screen, and the phone.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, with a community moderator, a member and the platform admin, report a nickname set by a SECOND moderator.
2. On the web, open 'Modifier les pseudos' as that second moderator. PASS: the 'Pseudos signales' section is drawn with the reported text, a clear control and a dismiss control, and the member sees no such section.
3. Repeat the screen on the Mi 9T (and the iPhone 12 if available). PASS: the same section, legible and with no horizontal overflow.
4. Clear then dismiss from the section and check the admin queue follows, as in the earlier API reading.

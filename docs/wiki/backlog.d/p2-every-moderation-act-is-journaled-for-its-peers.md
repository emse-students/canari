## P2 - no moderator sees what the other moderators of the same place did

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-15** ([moderation-authority](../moderation-authority.md#the-journal-and-the-notice),
decision 13): asked whether every act - hide, delete, unmask, a moderation read, a mute - should
leave a trace visible to *"les autres moderateurs du meme lieu (BDE, bureau, institution)"* and to
the platform admin, the owner answered *"Oui, visible des pairs"*. The owner's framing: *"Canari repose aussi sur les bons
usages, et des gens qui n'abusent pas de leurs permissions"* - visibility rather than walls.

**Today** an act leaves a server log line (`[MODERATION]`, `[MUTE]`, `[LIVE]`) read by nobody in the
app, and the state it changed (a hidden flag, a mute row's `mutedBy`). A mute row keeps only its last
writer, and a moderation read (#3561) logs a line.

**The change.**

- ONE append-only table in social-service (a plain additive migration), one row per act: the act's
  kind, the target (content kind and id, or person), the PLACE it was taken for (the BDE, association
  or institution whose authority it used, or `platform`), the actor, the reason when given, the time.
  Written in the same transaction as the act wherever the act is a database write, by ONE helper every
  act calls - a moderation read too, where #3561 now logs.
- Peers (the lead's reading, reversible): a row is listed to the members holding the same authority over the same place - the BDE's
  `MODERATE` members for a BDE act, the bureau (`POST_AS_ASSO` holders) for a place owner's act
  (a comment hidden under its post, a live ended or a line hidden by a co-holder), the institution's
  `MODERATE` members for its IM's act - and to every platform admin. Read through
  `GET /api/moderation/journal`, filtered by the same predicates that scope the queue; the client
  draws it as a tab of the moderation page.
- The actor IS named to peers (that is the point: peers see who did what); the target person is named
  only as the queue already names them. The notice to the person themselves never names the actor
  ([the notice](../moderation-and-blocking.md#the-notice-of-a-moderation-act-decision-14-built-2026-12-06)).
- Retention (the lead's reading, reversible): the reports' policy (90 days after the act), by the same weekly cron, written on
  [moderation-and-blocking](../moderation-and-blocking.md#retention-one-policy-one-place) and in the
  GDPR register ([register-of-processing](../compliance/register-of-processing.md)) - a new
  processing of personal data, so both change in the same pull request.

**Proof.** A spec per act kind that the act writes exactly one row in its transaction (a failed act
writes none); a PostgreSQL spec of the journal's scope (a BDE moderator sees its BDE's rows and not
another BDE's; a holder sees its bureau's; the platform admin sees all); an assertion that every route
guarded by a moderation predicate calls the journal helper (a list of routes, so a new act cannot
forget it). The `[JOURNAL]` rows of the
[grid spec](the-moderation-authority-grid-is-asserted-by-table-driven-specs.md).

_2026-11-30: a bio erasure already writes its own record, `bio_erasures` (core-service migration 035: actor, role, reason, the erased text, time), in the transaction of the act ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)). This entry ADOPTS that row for the bio act - it is shown to the peers, not written a second time._

_2026-12-02: BUILT (migration 195, [mechanism](../moderation-and-blocking.md#the-moderation-journal-decision-13)): the table, the helper in every act's transaction, the route-list spec, the scope per place against PostgreSQL, the erasure and the 90-day cron, the moderation page's Journal tab. Readings taken by the lead (reversible): a global admin's act is `platform` and read by admins only; a moderation read is one row per actor and target; the queues' own lists are exempt; a community's own moderators are parked ([open question](../open-questions.md#is-a-communitys-own-moderation-journaled---decided-owner-2026-12-06)). Built on the live co-holders entry: a holder ending a live (`live_ended`), removing a viewer and hiding a line (after the end too) journal as the bureau; staff closing a line's reports journal each review._

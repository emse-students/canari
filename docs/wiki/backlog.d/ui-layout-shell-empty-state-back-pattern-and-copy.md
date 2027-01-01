## P2 - Screen layout: three readings left (mail screen, occurrence editor, phone dialogs)

target: 1.12.6
deferred: 2026-12-29 access-missing: no school mailbox on any bench account, so the mail screen never mounts on dev (item 1).

_Consolidated by chantier (owner decision, 14 December 2026). The settings master-detail, the muted-text, contrast and tu guards, the one back arrow, the one empty state, the native "tu" strings and the forms files' muted text are shipped (2026-12-24: the allowlist of faded elements is down to two decorative ones). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - dark mode and the desktop grid: the readings that are left

Built 2026-12-24 ([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-24-the-placeholder-strength-and-the-desktop-grid-settled-lead-reversible)):
one placeholder token (80% of muted, held at 3:1 in both themes), the directory, forms and shop settled as not master-detail.
Also built 2026-12-25: the poll composer, the occurrence editor and the republish dialog moved onto `Modal variant="form"`
([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-25-three-more-forms-became-phone-pages-lead-reversible)).

Read 2026-12-29 on `1.12.5-alpha.2` (dev, a bench test account with fictional data): the placeholder strength PASSED on the web at
1280 and 1920 px (form question 4.2:1 light and 10.6:1 dark, chat composer and search 3.7-3.9:1 and 7.9-9.6:1, mute dialog 4.7:1 and
9.5:1), and on the Mi 9T in light and dark (the form builder's description and question hints, the universal search field, the chat
composer: each reads as a hint beside typed text). The poll composer and the republish dialog PASSED on the web (centred dialog from
`sm`, edge to edge at 390 px). Those lines are deleted from this entry.

**Still owed (read on 1.12.6-alpha.6, the lead, with the bench seat of `tools/dev-seed/bench.ts`, a reversible dev write the lead may do; item 1 stays deferred, no school mailbox on a bench account):**

1. Mail compose and search, web and phone: the bench account has no school mail address on dev, so the mail screen never mounts.
   Needs an account that has one (deferred above).
2. The occurrence editor, web and phone. Seat the bench account first (below), then open the BDE's weekly event "Séance hebdomadaire
   fictive (banc d'essai)" in `/calendar` and edit one session.
3. The moderation mute dialog on the phone (the web half passed): after seating, `/admin/moderation` or a person's moderation tab, on
   a person of the BDE's space (Bruno, Chloe or Ines Fictif). The republish dialog as a phone page: republish the `Fanfare Fictive`
   post "Répétition générale" as the BDE. The poll composer as a phone page needs a community channel, which is MLS and so cannot
   be seeded: create a community and a channel through the app, then open the composer.

**Seating the bench account** (once per reset, after the account has signed in on dev; the subject is the one the admin grant uses,
[dev-bench-seats](../infrastructure/dev-bench-seats.md)):
`bun tools/dev-seed/bench.ts <subject> | docker exec -i "$DEV_PG" sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d auth_db'`.

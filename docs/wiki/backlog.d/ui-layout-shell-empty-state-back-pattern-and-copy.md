## P2 - UI homogeneity: desktop shell and the dark-mode placeholder strength (what is left)

target: 1.12.5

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

**Still owed:**

1. Mail compose and search, web and phone: the bench account has no school mail address on dev, so the mail screen never mounts. Needs an
   account that has one.
2. The occurrence editor, web and phone: the dev seed holds no recurring event the account can edit (the button needs a series
   session); making one means a pending event for validation.
3. The moderation mute dialog on the phone (the web half passed): a moderator seat on the Mi 9T. Likewise the poll composer and the
   republish dialog as phone pages: the poll composer lives in a community channel and the republish dialog on a published
   association post, neither opened in the phone session.
4. A defect seen on the way, not fixed: at 1280 px (light) the month grid of `/calendar` is wider than its column, so the Sunday column
   is cut off and a horizontal scrollbar shows under the grid; at 1384 px it fits.

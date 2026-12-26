## P2 - UI homogeneity: desktop shell and the dark-mode placeholder strength (what is left)

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026). The settings master-detail, the muted-text, contrast and tu guards, the one back arrow, the one empty state, the native "tu" strings and the forms files' muted text are shipped (2026-12-24: the allowlist of faded elements is down to two decorative ones). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - dark mode and the desktop grid: the readings that are left

Built 2026-12-24 ([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-24-the-placeholder-strength-and-the-desktop-grid-settled-lead-reversible)):
one placeholder token (80% of muted, held at 3:1 in both themes), the directory, forms and shop settled as not master-detail.
What is left is the lead's reading, on the web build at 1280 and 1920 px and on the Mi 9T, light and dark: the placeholders of a
form question, the Mail compose and search fields, the moderation mute dialog and the chat composer read as a hint and not as
typed text; and the owner's before and after of the dashboard hubs. The composer hint span joined the token 2026-12-25 (the allowlist holds one decorative tile).

Also built 2026-12-25: a sweep of the modal forms still shown as a card on a phone (the poll composer, the occurrence editor, the
republish dialog) moved them onto `Modal variant="form"`; the rest are one-field dialogs or flush bottom sheets by design
([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-25-three-more-forms-became-phone-pages-lead-reversible)).
The phone and 1280/1920 px screenshots of those three forms are the lead's reading too.

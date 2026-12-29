## P2 - UI homogeneity: desktop shell and the dark-mode placeholder strength (what is left)

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026). The settings master-detail, the muted-text, contrast and tu guards, the one back arrow, the one empty state, the native "tu" strings and the forms files' muted text are shipped (2026-12-24: the allowlist of faded elements is down to two decorative ones). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - dark mode and the desktop grid: the readings that are left

Built 2026-12-24 ([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-24-the-placeholder-strength-and-the-desktop-grid-settled-lead-reversible)):
one placeholder token (80% of muted, held at 3:1 in both themes), the directory, forms and shop settled as not master-detail.
What is left is the lead's reading, on the web build at 1280 and 1920 px and on the Mi 9T, light and dark: the placeholders of a
form question, the Mail compose and search fields, the moderation mute dialog and the chat composer read as a hint and not as
typed text. The composer hint span joined the token 2026-12-25 (the allowlist holds one decorative tile).

Also built 2026-12-25: a sweep of the modal forms still shown as a card on a phone (the poll composer, the occurrence editor, the
republish dialog) moved them onto `Modal variant="form"`; the rest are one-field dialogs or flush bottom sheets by design
([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-25-three-more-forms-became-phone-pages-lead-reversible)).
The phone and 1280/1920 px screenshots of those three forms are the lead's reading too.

### Web reading, 2026-12-29 (build `1.12.5-alpha.2`, `dev.1a9b39d`, read from `/api/version` on dev)

Taken by the lead agent on the dev estate with a bench test account (fictional data), at 1280 and 1920 px, light and dark.
Criterion: the placeholder reads as a hint and not as typed text (80% token, 3:1 or better in both themes); a `Modal variant="form"`
is the centred dialog from `sm` up and edge to edge on a phone. Measured contrast of the placeholder against its own field:

| Item | Verdict | Notes |
| --- | --- | --- |
| Form question placeholder (fill page) | PASS | 4.2:1 light, 10.6:1 dark; clearly lighter than typed text in both. |
| Chat composer hint and chat search | PASS | 3.7-3.9:1 light, 7.9-9.6:1 dark; same at 1280 and 1920. |
| Moderation mute dialog (reason field) | PASS | 4.7:1 light, 9.5:1 dark. In dark the hint sits close to the label above it in brightness; readable, still grey against white typed text. |
| Poll composer | PASS | Centred 512 px dialog at 1280 and 1920, edge to edge at 390 px; placeholders as above. |
| Republish dialog | PASS | Centred 384 px dialog at 1280 and 1920, edge to edge at 390 px, buttons in the footer. |
| Mail compose and search | NOT TAKEN | The bench account has no school mail address on dev ("reconnect with MiConnect to activate"), so the mail screen never mounts. Owed on an account that has one. |
| Occurrence editor | NOT TAKEN | The dev seed holds no recurring event the account can edit (the button needs a series session); making one means a pending event for validation. Owed. |

Seen on the way, not fixed here: at 1280 px (light) the month grid of `/calendar` is wider than its column, so the Sunday column is cut
off and a horizontal scrollbar shows under the grid; at 1384 px it fits.

The Mi 9T half stays owed.

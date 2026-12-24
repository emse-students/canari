## P2 - UI homogeneity: desktop shell, back pattern, dark mode and the tu voice (what is left)

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026). 2026-12-17: a batch built the settings master-detail, the
muted-text and contrast guards, the tu guard and the first back migrations; 2026-12-22: the one back arrow (`BackArrow`, link or step button) and the one empty state are
migrated everywhere and their guards are absolute, no ratchet (`backPatternGuard.test.ts`, `emptyStateGuard.test.ts`). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - dark mode and the desktop grid: the readings that are left

Built 2026-12-24 ([decision](../decisions/2026-12-17/ui-layout-batch.md#2026-12-24-the-placeholder-strength-and-the-desktop-grid-settled-lead-reversible)):
one placeholder token (80% of muted, held at 3:1 in both themes), the directory, forms and shop settled as not master-detail.
What is left is the lead's reading, on the web build at 1280 and 1920 px and on the Mi 9T, light and dark: the placeholders of a
form question, the Mail compose and search fields, the moderation mute dialog and the chat composer read as a hint and not as
typed text; and the owner's before and after of the dashboard hubs. The 6 forms-file faded elements leave the allowlist of
`mutedTextOpacity.test.ts` with #5266.

### P3 - the app says "tu" everywhere

The French file is converted and guarded (`frenchVoice.test.ts`, no count exemption). Left: the native strings (Android
`strings.xml`, the iOS strings, `push_text.rs`) still say "vous" and are verified by compiling. The legal texts, the privacy
policy and the store texts keep their own voice for good (owner, 2026-12-17).

# The owner's decisions of 2026-12-08: the UI-homogeneity programme for 1.10.2

Recorded so no question answered here is asked again. The owner reviewed screenshots of every screen
(web on a phone and on a desktop, Android, iOS) and approved six recommendations. Charter principle 7,
simplicity ([principes](../../principes.md)): one way to draw a thing, not several that each look
right where they stand.

## The calendar

1. **The visible bugs are 1.9.2 work**, done by other workers: not part of this programme.
2. **Items 2 to 6 below were to ship in 1.10.0 (~Dec 30); 1.10.0 shipped on 2026-12-10 without them and the owner moved them to 1.10.2 (2026-12-12)**, as the entries listed under "The plan".

## The six recommendations, and what the owner answered

1. Visible bugs: see the calendar above.
2. **ONE BUTTON SCALE. The decision of 2026-11-07 is KEPT** ([controls](../frontend/controls.md)): 40px
   high, 8px corners, yellow only for the primary action, the thin grey field edge for the secondary,
   and `compact` (32px) only for dense toolbars. **Pills (999px) are for chips, filters and badges
   only.** The "pill everywhere" proposal that preceded this answer is REJECTED, and the 8px corner is
   confirmed (2026-12-08).
3. **ONE BACK PATTERN: a single arrow at the top left, no text, the page title beside it, everywhere**
   (web phone, web desktop, Android, iOS). The system back gesture or button does the same thing. On
   native the navigation bar is OPAQUE, not a floating pill. Built in the foundation pull request:
   `layout/PageHeader.svelte` is the only thing that draws it, and `backPatternGuard.test.ts` refuses
   "Retour aux ..." text links, breadcrumbs and hand-made arrows. This supersedes the "every crumb is a
   link" shape of [section-navigation](../frontend/section-navigation.md) for the ARROW (the hubs, their
   routes and their guards are unchanged; the closed chantier is not reopened beyond that).
4. **ONE DESKTOP GRID**: navigation on the left and a centred content column of limited width
   (about 680px for reading pages such as the feed and settings, wider for tables and the calendar),
   Facebook-style, ONE width rule per page type, including a list and its detail side by side where
   relevant (directory, settings, forms, shop). Numbers: [design-reference](../frontend/design-reference.md#15-the-back-arrow-and-the-desktop-grid-owner-2026-12-08).
5. **ONE EMPTY STATE**, with its own icons for payment success and cancel instead of the 404 red cross.
6. **ONE SHELL FOR THE LEGAL PAGES** (they had no header, no tab bar and a beige gradient). Also:
   dark-mode contrast (the dashboard's subtitles, the Mail fields almost invisible), and the native
   "Nouvelle discussion" opening in a real sheet with a handle and a swipe down to close.

## Why the decision of 2026-11-07 was not respected

`controlsGuard.test.ts` is a RATCHET: it stops a NEW hand-drawn control, and a listed file may not
grow. Nobody planned to drain the stock. Measured with the ratchet file itself
(`frontend/src/lib/styles/rawControlsRatchet.json`):

| Date | Files | Raw controls |
| --- | --- | --- |
| 2026-11-07 | 263 | 833 |
| 2026-12-08 | 251 | 787 |

Thirty-one days moved the count by 46 controls, 5.5 percent, while the guard stayed green every day.
A guard that only forbids growth proves nothing about the stock it leaves in place, so the screens the
owner reviewed still showed every old drift.

**The lesson: a ratchet with no drain plan is not a convention.** A ratchet is a stage, never a
destination: the day it is written it carries a dated plan to reach zero, one entry per zone, in the
backlog.

## The fix the owner chose

- **Drain the stock to ZERO before 1.10.0**, one pull request per zone. Each lowers the ratchet with
  `CANARI_RATCHET_WRITE=1`, and the last one deletes the ratchet file so the guard becomes absolute.
- **Apply the same mechanism to EVERY family**: a mandatory component plus a test, with its own
  ratchet and its own drain entries. The families: the button (exists), the header with the back arrow
  (built in the foundation pull request), the empty state, the desktop page layout, the legal-page
  shell.

## The plan

Every entry targets `1.10.2` (1.10.0 shipped on 2026-12-10 without them; owner, 2026-12-12, brought the dormant drafts to 1.10.2) ([plan](../plan.md)):

- eight zone entries, `backlog.d/p2-controls-drain-<n>-of-8-*.md` (787 raw controls in 251 files in all);
- [the empty state](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---one-empty-state-with-its-own-icons-for-payment-success-and-cancel);
- [the desktop layout shell](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---one-desktop-grid-navigation-on-the-left-a-centred-column-of-limited-width);
- the legal-page shell (shipped in 1.10.2; the tab bar and the sidebar stay hidden on `/legal` by design, `+layout.svelte` `isLoginPage`, line 155, which the deleted p2-ui-legal-pages-shell entry had asked to show);
- [dark-mode contrast](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---a-dedicated-dark-mode-pass-contrast-shadows-glass);
- [the native "Nouvelle discussion" sheet](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---native-nouvelle-discussion-opens-in-a-real-sheet-with-a-handle-and-swipe-down-to-close);
- [the rest of the back-pattern stock](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---one-back-pattern-migrate-the-remaining-hand-made-backs);
- [the raw-controls ratchet reaches zero](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---the-raw-controls-ratchet-reaches-zero-and-its-file-is-deleted-the-guard-becoming-absolute).

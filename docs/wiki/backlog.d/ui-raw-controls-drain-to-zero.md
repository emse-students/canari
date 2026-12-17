## P2 - UI homogeneity: drain the raw controls in seven zones, then the ratchet reaches zero

target: 1.11.2

**Wrong:** hand-drawn `<button>`, `<select>` and text `<input>` remain outside `components/ui/`
([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). Each zone below is one pull
request. The files left per zone are NOT listed here: the ratchet file `frontend/src/lib/styles/rawControlsRatchet.json`
(find it with `rg --files | rg rawControlsRatchet`) is the one list, and it only shrinks.

**Build:** every hand-drawn control becomes `ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for a surface's primary action,
`size="compact"` (32px) only for a dense toolbar, a pill (999px) for chips, filters and badges only. A
whole tappable surface takes the `bare` variant, never a raw tag. `ui/Button` and `ui/Input` have a
bindable `el` handle for a caller that anchors a popover or moves focus; a hand-written action on a
button becomes `{@attach fromAction(action, () => params)}`.

**Check:** in `frontend/`, `CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts`
and commit the lowered ratchet file; every file of the zone must be gone from it, or the pull request says
which component is missing. Zone 1/8 (posts and channels) shipped.

### P2 - Controls drain 2/8: associations, institutions, shop (92 raw controls, 33 files)

Zone: the association pages and their edit hubs, lists, institutions, the shop, the join pages (partly shipped: `shop/AmountPicker`, `PartnershipCardList`, `ProductPurchaseButton`, see `changelog.d/raw-controls-drain-moderation-settings-shop.md`). Done when its files are gone from the ratchet file.

### P2 - Controls drain 3/8: chat and sidebar (98 raw controls, 24 files)

Zone: chat and sidebar. Done when its files are gone from the ratchet file.

### P2 - Controls drain 4/8: messages, live, notifications (83 raw controls, 26 files)

Zone: messages, live, notifications. Done when its files are gone from the ratchet file.

### P2 - Controls drain 5/8: forms and pricing (100 raw controls, 19 files)

Zone: forms and pricing. Done when its files are gone from the ratchet file.

### P2 - Controls drain 6/8: bookings and reels (95 raw controls, 35 files)

Zone: bookings and reels. Done when its files are gone from the ratchet file.

### P2 - Controls drain 7/8: administration, settings, moderation (98 raw controls, 30 files)

Zone: administration, settings, moderation (partly shipped: the moderation components and most settings sections, same changelog fragment; still raw: the monospace text input of `SettingsBackupSection` and `SettingsDangerZone`, which `ui/Input` does not offer yet, and the Minesweeper cell and modal). Done when its files are gone from the ratchet file.

### P2 - Controls drain 8/8: shared, profile, calendar, auth and the long tail (123 raw controls, 50 files)

Zone: shared, profile, calendar, auth and the long tail. Done when its files are gone from the ratchet file.

### P2 - The raw-controls ratchet reaches zero and its file is deleted, the guard becoming absolute

The last step of the controls drain ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)): once the eight zone entries
(`p2-controls-drain-*`) have shipped, `frontend/src/lib/styles/rawControlsRatchet.json` is empty. In
that pull request delete it, and turn `controlsGuard.test.ts` into an absolute guard: no
`<button>`, `<select>` or text `<input>` outside `components/ui/`, with no list to add to. Remove
the ratchet-writing test and the "ratchet" wording from `controls.md` and `controlsGuard.test.ts`,
and do the same for every family ratchet that reached zero by then (the back pattern, the empty state,
the layout, the legal shell). Done when `git ls-files '*Ratchet.json'` lists nothing for the UI.

Owed by the later zones: `iconButtonScale.test.ts` now also scans `<Button variant="bare">`, and its
`SIZED_BY_A_NEIGHBOUR` list carries the bare Buttons of the chat, mail and settings zones (the padded
`ConversationMediaPanel` header pair and `MailRow` should take the shared icon class when their zone drains).

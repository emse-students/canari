## P2 - UI homogeneity: drain the raw controls in seven zones, then the ratchet reaches zero

target: 1.12.1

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
which component is missing. Zones 1/8 (posts and channels) and 2/8 to 6/8 (associations and shop, chat and sidebar, messages, live and notifications, forms and pricing, bookings and reels) shipped; in the reels zone the controls over a camera or a video picture (glass chips, tool bars, the rail) are `bare` Buttons wearing their own look, and a long-press or double-tap action is a `{@attach fromAction(...)}`; in the forms zone a dense grid cell (the column chip, the stepper halves, the price corner) is a `bare` Button wearing its layout, listed in `iconButtonScale.test.ts`, and the price boxes are `Input density="compact"` with the euro sign in its `trailing` snippet; `animate:` and `transition:` cannot sit on a component, so the element carrying them is a wrapping `div`.

Zone 7/8 (administration, settings, moderation) shipped too: the monospace fields are `Input` with `inputClass="font-mono"`, a search field's icon and clear button sit in `Input`'s `leading` and `trailing` snippets, an admin icon button is a `bare` Button wearing `ui-icon-button`, and the Minesweeper cell and the modal's chips and tiles are `bare` Buttons whose `.ms-cell`, `.ms-chip` and `.ms-tile` rules became `:global` (a class handed to a component never reaches a scoped rule).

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

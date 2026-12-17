# Layout, overlays, widgets and scrolling rules

How the frontend places things on screen: stacking, portalled overlays, page widths, container sizing, shared widgets and the bottom bar. Most of these defects are invisible to `check`, `lint` and unit tests, so a newcomer must measure in a real browser before believing a class list. The page scroller is `.page-scroll-wrap` (a wrapper that carries the swipe-between-tabs gesture); a "rung" is one z-index level of the layer ladder.

## Where the code is

- `frontend/src/app.css` - tokens, the layer ladder, `.page-scroll-wrap`.
- `frontend/src/lib/actions/` - `portal.ts`, `fixedPopover.ts` (`bindFixedPopover`), `focusTrap.svelte.ts`, `preloadRouteOnView.ts`.
- `frontend/src/lib/components/shared/Modal.svelte` - the dialog shell.
- `frontend/src/lib/components/layout/pageWidth.ts` - the page-width shapes.
- `frontend/src/lib/components/ui/controlClasses.ts` - `controlClass`.
- `frontend/src/lib/components/chat/ChannelSettingsPanel.svelte`, `ConversationTile.svelte`, `navigation/BottomNav.svelte`.
- `frontend/scripts/logo-render.mjs` - the app icon source.

## Rules

### Stacking, portals and anchors

- **Anything that must escape a page is portalled to the body with `$lib/actions/portal`.** Because `.page-scroll-wrap` has `will-change: transform`, which makes it the containing block for every `position: fixed` child and its own stacking context, so a z-index inside a page is only compared with its siblings. `transform`, `filter`, `opacity < 1`, `contain: paint` and `isolation: isolate` are the same trap. Enforced by: `frontend/src/lib/actions/focusTrap.test.ts`, `fixedPopover.test.ts`.
- **Do not measure, scroll to, or read the containing block of a node that is about to be portalled; focus an overlay with `preventScroll`.** Because a portalled overlay is created in place and moved one effect later, and the child's action (`use:focusTrap`) runs first, so a plain `.focus()` scrolls the page to reveal a control laid out at scroll offset zero. Enforced by: `focusTrap.test.ts`.
- **A zero-sized rect is not an anchor.** Because `getBoundingClientRect()` on a `display: none` node returns all zeros, a legal rect at the window origin, so every clamp accepts it and the panel lands in the corner. `bindFixedPopover` refuses it and warns; the cause is always a caller naming a node its own CSS hid. Enforced by: `fixedPopover.test.ts`.
- **Two controls that open the same surface differently must say which they are.** Because a DOM query such as "is there a toolbar strip?" succeeds in both cases (the strip is in the tree at every width, only `hidden md:block`), so the opener must pass the fact (hover toolbar or long-press sheet) and that value must also be the visibility state.
- **An anchored dropdown is portalled, never absolutely positioned, and is a disclosure.** Because a modal body clips on both axes; the portalled panel needs an `id` with `aria-controls` on its trigger, and `role="menu"` is wrong because it promises arrow-key roving focus the component does not provide. Detail: [frontend architecture](frontend/architecture.md).
- **A rect read during a transition is the transition's, not the layout's.** Because `getBoundingClientRect()` includes transforms; compute the resting box from inputs a transform cannot touch (`offsetHeight`, the computed `top`/`bottom` of a positioned element), never wait for `transitionend`.
- **A handler on `svelte:window` is bubble-phase, so stopping propagation below it silently deletes it.** Because `Modal.svelte` stops `keydown` on its panel; `focusTrap` moves focus inside the panel so no key originates elsewhere. A key is handled where it lands. `click` and `keydown` do not need the same treatment because they share an element.
- **A blocking gate is shut on every dismissal path, including the back gesture.** Because `Modal.svelte` with `dismissible={false}` must also stop registering a history entry (otherwise `onPopState` calls `onClose` and an unpoppable entry eats a back press). Enumerate the paths into a decision before trusting a flag, and register at the same place as the handlers. **A gate must carry its own way out**: the PIN gate's ordinary sign-out stays on screen and pressable while an unlock is in flight. Enforced by: `frontend/src/lib/components/auth/PinModal.exits.svelte.test.ts`.
- **Two dialogs that look alike share one shell** that owns chrome, focus and Escape, and deliberately not the content area. Because two copies stay plausible while they drift. Detail: [posts](frontend/modules/posts.md).

### Widths and sizing

- **A page width is one of three named shapes in `pageWidth.ts` (`reading`, `tool`, `grid`), never a `max-w-*` at a call site.** Because a reading measure limits a line of text and means nothing to a grid; capping a container of cards just draws fewer columns, and widening without a column ladder (`sm:grid-cols-2` stays two columns at 1600px) changes nothing. Enforced by: `frontend/src/lib/components/layout/pageWidth.test.ts` (the set stays at three, strictly ordered).
- **A grid class is not evidence of a grid page: read what is inside it.** Because `sm:grid-cols-3` may be three filter inputs above a full-width list; a grep over class names builds a table that looks measured and is not.
- **Derive a repeated count from the measured width, and give the items no minimum width.** Because a fixed count (the voice-message waveform's 40 bars) overflows a narrow bubble, and a `min-w-[Npx]` on a flex child is a promise the container cannot keep.
- **A `md:` or `sm:` inside a panel asks the wrong question; arm `@container` once on the box and spell every width against it.** Because the conversation side panel is a drawer at 28rem max and a 20rem column, so it is narrowest on the widest screens; `min-w-0` on the flexible child removes overflow, and a translation can lengthen the button beside it. Keep viewport variants (`md:hidden`) for which controls exist (a device question) and container variants for how much room there is. Enforced by: `frontend/src/lib/components/chat/sidePanelWidth.test.ts`.
- **A declared column width under `table-layout: fixed` is a proportion unless the table's own width is named.** Because nine `8rem` columns in a narrower box measured unequal; name the total (`width: calc(var(--cols) * var(--col))`), the wrapper scrolls past it, and below it every column stretches by the same factor. See [forms](frontend/modules/forms.md).
- **A utility appended after a shared class string does not win; a shared string takes a variant.** Because Tailwind orders its output by scale, not by attribute order, so `{controlClass()} py-2 text-sm` loses to the shared `py-3 text-base`: call `controlClass(invalid, 'compact')`. Enforced by: `frontend/src/lib/components/ui/noFieldFocusHighlight.test.ts` (exercises `controlClass`).
- **A variant outlives the layout it was written for.** Delete what only a deleted layout positioned; the tell is a second copy of the same controls behind complementary queries (`md:flex` and `md:hidden`), as in `ChannelSettingsPanel`.
- **Render real markup against the app's compiled stylesheet and read `getBoundingClientRect()`, at the narrowest and widest widths the container declares (its own `min-w-*` and `max-w-*`).** Because layout defects pass `check`, `lint` and every test, and a defect measured at one viewport is measured nowhere. Prefer pinning a placement as a pure function no viewport can flatter.
- **An icon that clears its four sides is still cropped by a circular mask; measure the reach and put the margin in the vector.** Because a drawing's extremities sit on the diagonals, far beyond what the eye estimates, and a tab chip, launcher and rounded tile all scale the whole canvas. The inset factor has one home, `frontend/scripts/logo-render.mjs`. Enforced by: `frontend/src/appIcons.test.ts` (checks against the circle, not the square).
- **An initial is a code point, not `s[0]`.** Because `s[0]` is a UTF-16 unit and returns a lone surrogate for an emoji; use `getInitials` in `$lib/utils/avatar`, never a local copy. Enforced by: `frontend/src/lib/utils/avatar.test.ts`.
- **Use the `app.css` tokens, never a one-way colour** (a light-only or dark-only class). Because it is a dark-mode bug; `bun scripts/find-oneway-colors.mjs` lists them and the intentional remainder stays. Detail: [frontend architecture](frontend/architecture.md).

### Scrolling under a fixed bar, and gestures

- **Whatever scrolls under a `fixed` element reserves the space for it, and that reservation is separate from the scroll.** Because a fixed element reserves nothing, and the chat shell cancelling `.page-scroll-wrap`'s bottom padding took the bottom-nav reservation with it. Enumerate what a cancelled rule was carrying, not what it is named after. See [mobile](frontend/mobile.md).
- **A scroll that cannot move because the content fits looks like a broken scroll.** Measure the container's geometry (`scrollHeight` against `clientHeight`) before touching a gesture handler; the defect was content hidden behind the bar.
- **A control with nothing to do must decline, not spin.** Because a spinner promises work; the conversation list is push-fed while the socket is up, so pull-to-refresh asks per gesture whether there is work rather than sleeping a fixed time.
- **An overlay anchored to a thumb moves what is under it, never itself, and the room is made first.** Because `scrollTop += overlap` is a no-op when the pressed message is last and already at maximum scroll; borrow the deficit as bottom padding while the overlay is open and return it on close, capped at the pressed element's own top. Detail: [design reference](frontend/design-reference.md).
- **A single tap waits for a second only where no second tap could take it back.** Because a double tap that likes holds the click only on media that opens a viewer; where the single tap is its own undo (a reel's controls) the pair cancels itself. A click with no pointer (`detail === 0`) is never counted. See [posts](frontend/modules/posts.md).
- **A shared gesture is shared as arithmetic, not as a component.** Because the two zoom models are not interchangeable and "unzoom puts it back" is what a user assumes. See [posts](frontend/modules/posts.md).
- **A bare-domain link cannot be decided by TLD shape in French; use an exact whitelist.** Because ordinary words end like domains. See [posts](frontend/modules/posts.md).
- **A bottom bar outside `.page-scroll-wrap` carries `touch-manipulation`.** Because in the Android WebView such a control waits for a possible double tap; the wrapper's `pan-y pinch-zoom` turns that off only inside the page, and the property is set on the bar, not on `html`. Enforced by: `frontend/src/lib/components/navigation/tabTapPath.test.ts`.
- **A route's code is preloaded once per document through `use:preloadRouteOnView` / `preloadRouteCodeOnce`, never by `data-sveltekit-preload-code="viewport"` on a link that outlives a navigation.** Because SvelteKit re-scans links after every navigation and each preload re-resolves hundreds of dependency URLs. The memo holds successes and attempts in flight, never a failure; a failed preload is retried by the next caller, and navigation loads the code regardless. Enforced by: `frontend/src/lib/navigation/routeCodePreload.test.ts`.
- **A component a breakpoint hides is still mounted and paid for; gate the mount on the same breakpoint (`overlayLayout()`), not only the display.** Because `hidden xl:flex` decides the paint, not the work. See [community open budget](frontend/community-open-budget.md).

## See also

- [Frontend design reference](frontend/design-reference.md) - the layer ladder, widths, the long-press sheet.
- [Frontend architecture](frontend/architecture.md) - portals, popovers, theming.
- [Mobile](frontend/mobile.md), [posts module](frontend/modules/posts.md), [forms module](frontend/modules/forms.md), [community open budget](frontend/community-open-budget.md).

# UI rules: shared components, user-visible text and screen logic

This page holds the rules for the shared UI components of the web and mobile client (one SvelteKit 5 codebase in `frontend/`), for the text a member reads on screen, and for the Svelte 5 reactivity and screen-state traps that bit us. A "ratchet" below means a guard test that lists today's offenders in a file and may only see that list shrink. Read this before you add a screen, a dialog, a menu, a form control or a string a member will see.

## Where the code is

- `frontend/src/lib/components/ui/` - `Button`, `Select`, `Picker`, `Input`, `DateTimeField`, `SegmentedControl`, `FloatingSurface`, `controlClasses.ts`.
- `frontend/src/lib/components/shared/` - `VideoPlayer.svelte`, `ModalOverlay.svelte`, `Modal.svelte`.
- `frontend/src/lib/components/navigation/` - `SectionHub.svelte`, `Breadcrumb.svelte`; `frontend/src/lib/navigation/` - `places.ts`, `tabQuery.ts`.
- `frontend/src/lib/stores/` - `videoSound.svelte.ts`, `confirm.svelte.ts`.
- `frontend/src/lib/actions/` - `focusOnMount.ts`, `dndzoneRendered.ts`, `playWhileVisible.ts`, `portal.ts`, `clickOutside.ts`.
- `frontend/src/lib/utils/historyOverlayStack.ts`, `frontend/src/lib/utils/appForeground.ts`.
- `frontend/src/lib/guidance/guides/index.ts` (the in-app "What's new").
- Guards: `frontend/src/lib/styles/controlsGuard.test.ts`, `frontend/src/lib/styles/sectionMenus.test.ts`, `.github/scripts/tests/no-long-dashes.test.mjs`.

## Rules

### Text a member reads

- **Show only what is new and visible in the in-app "What's new": at most three one-line items, no fix, nothing technical.** Because it is a greeting, not a changelog; a version with nothing new sets `NO_NEWS_FOR` to that version and shows none. The store text may be longer. Enforced by: `frontend/src/lib/guidance/guideNews.test.ts`.
- **User-visible text never shows technical internals: keys, fingerprints, ids, device clocks, "the server decides", sync states.** Because the interface must be user friendly. Say the outcome in plain words; the data stays in the code and the log. The one exception is a screen whose explicit purpose is security verification, and that screen is named, never assumed. A device version reads like "Canari 1.5.2".
- **A status line says the state in a few words, the button says the action, and no explanation sentence sits between them.** Because a paragraph squeezed beside a button on a phone is noise: "Notifications disabled on this device." then "Enable", stacked.
- **A page that shows an OS state (a permission) re-reads it when the app returns to the foreground, with `onAppForegroundChange`, not a timer.** Because the permission can be granted outside the app.
- **No long dash and no bullet glyph anywhere in the repository: `-` and one middle dot only.** Because the owner decided it; it covers messages, native strings, notifications, store texts, code, comments and docs. Enforced by: `no-long-dashes.test.mjs`, minus an allowlist of what is not ours (vendored patches, the emoji dataset, a checksum-pinned shipped migration, an iOS secure-field fixture).
  - A separator between two parts of a line is the middle dot U+00B7 with one ordinary space each side, built from ONE constant when code builds it (`PREVIEW_SEPARATOR` in `apps/chat-delivery-service/src/utils/url-guard.ts`). A dash inside a sentence is ` - ` or a rewrite; a range is `10-20`; a list bullet is a markdown `-`.
  - A notification carries no separator at all: the mail notification puts the sender in the title field and the subject in the text field.
  - A source that must name a long dash (a trimming regex, a test input) writes `\p{Pd}` or builds it with `String.fromCharCode`, never the glyph.
  - Renaming a heading changes its GitHub anchor (`a - b` becomes `a---b`); `wiki-links.test.mjs` catches a broken link into it.

### Shared components and menus

- **A button, a select and a text field are the three components, and no screen draws one itself.** Because they share one 40 px box (`.ui-control`, `--control-*` tokens): primary is the only yellow, secondary is the field edge on a neutral fill, `compact` (32 px) is for dense toolbars only. Enforced by: `controlsGuard.test.ts`, which fails a file outside `ui/` that gains a raw `<button>`, `<select>` or text `<input>`; its list (`rawControlsRatchet.json`) only shrinks and a new file is never added.
- **A ratchet with no drain plan is not a convention.** Because a guard that only forbids growth stayed green while the offender count barely moved. A guard that lists its offenders is born with a plan to empty the list, one backlog entry per zone, and ends with its file deleted. Every UI family (back arrow, empty state, page layout, legal shell) gets one mandatory component plus a test.
- **A choice is drawn by the app, never a native `<select>`.** Because on Android a select opens the system dialog with its own font and radios, and it cannot draw what the choice is about (avatars, not bare names). Use `ui/Picker.svelte` (a sheet under `40rem`, a popover above, a listbox either way; `variant="field"` for a settings form) or `ui/Select.svelte`. The app has no native select left, so one reappearing is a regression.
- **A date is `ui/DateTimeField.svelte`, never `type="datetime-local"`.** Because the native input opens the system's own dialogs twice. Both it and the pickers open in `ui/FloatingSurface.svelte`, the one sheet/popover shell.
- **A menu is a fixed segmented control or a hub of route sections; there is no third shape.** Because hidden menus were the defect: a scrolling strip hides what is past its edge and a wrapped grid eats half a phone.
  - About three short labels: `ui/SegmentedControl.svelte`, every entry visible at 320 px, the page's segment in `?tab=` through `navigation/tabQuery.ts` (no history entry).
  - More entries, or entries gated per reader: `navigation/SectionHub.svelte` rows linking to route sections under `navigation/Breadcrumb.svelte`, ONE table per area deciding both the row and the route guard, the same hub on a wide screen (no rail).
- **Nothing but `historyOverlayStack` writes the History API.** Because a raw `replaceState(null, ...)` erases the router's entry state that Back reads. Enforced by: `sectionMenus.test.ts`, which also fails a hand-drawn tab row and a stray `role="tablist"`.
- **A route is only as reachable as the narrowest surface that links to it, and `display: none` leaves the link in the DOM.** Because "is this linked" cannot be answered from source: a sidebar anchor hidden below `md` exists for a grep and has a 0 x 0 box for a finger. Ask it of a laid-out document at the width in question (the bottom bar draws only the `mobileNav` places in `navigation/places.ts`). A panel with ONE caller belongs to that caller's platform.
- **A video plays where it is, one at a time, muted while on screen, and one store says whether any makes sound.** Because two soundtracks at once is a defect. An inline video is `shared/VideoPlayer.svelte` (`variant="feed"`; a conversation's is `"chat"`, played when asked), with no native controls; a tap is the sound, and the expand chip opens the viewer.
  - The sound is `stores/videoSound`, remembered per device: silent on the first ever run, written only by a reader's gesture, a stored "on" honoured at start only where an audible start needs no gesture. A viewer's `<video>` wears `use:followVideoSound` so its controls give the same answer.
  - `playWhileVisible` lets ONE video play in the app.

### Screen state and Svelte 5

- **A store with one slot and a promise per caller owes an answer to whatever it evicts.** Because the evicted promise otherwise never settles and its awaiter hangs for the rest of the process with no error. Evicting is a decision about that promise and must be spelt: `showConfirmAnswer` resolves the replaced dialog as `'replaced'` (`showConfirm` reads that as `false`) and logs it.
- **A prop is a `$state` proxy until proven otherwise, and `structuredClone` throws on one: copy with `$state.snapshot`, and test with a real proxy.** Because a unit test handing in a literal passes while the page, holding the object in `$state`, throws `DataCloneError` into the layout's error boundary. A helper that copies its input lives in a `.svelte.ts` module (so it can snapshot, see `frontend/src/lib/bookings/spaceSettings.svelte.ts`), and its test builds the input with `$state(...)`.
- **Never read children at action start, nor look an element up in an `$effect` that its own state change renders into.** Because Svelte 5.59 runs actions and effects before the sibling `{#each}`/`{#if}` blocks render. Put the move on the target's own action (`focusOnMount`) or follow the DOM (`observeChildren`, `dndzoneRendered`); never a timer.
- **An effect that fetches is keyed on the identity of what it fetches, never on an object re-derived from it.** Because a thread refetch hands every row a new parsed `mediaRef` object with the same content, so an effect keyed on the object tears down and re-decrypts every attachment and spawns a PDF worker per thumbnail. Key it on a `$derived` string (`mediaBlobId` in `MessageBubble.svelte`) and read the object it names with `untrack`.
- **A file input lives as long as its picker can answer: mount it at the screen's root, never inside UI that the picker's own backgrounding unmounts.** Because on Android a system picker backgrounds the app, anything keyed on visibility (a released camera, a phase, a focus) may unmount the input, and the file then returns to a detached element whose root-delegated Svelte `onchange` never runs: no review, no error, no line. Every pick ends in a result or a toast with a log line.
- **A guard that refuses a network effect must not sit where it also refuses the local one.** Because community channels have no MLS group, so their read receipt cannot use the MLS outbox, and a guard saying so at the top of an effect that also writes the local read watermark left every salon at watermark 0 and made the unread badge count up. Refuse the unavailable branch where it is taken; an early `return` is a claim about everything below it.
- **`[].every(...)` is `true`: an "is there anything to do" guard on a list that has not loaded yet says no.** Because `markAllRead` returned early on a still-empty store and the read receipt was never sent. A vacuous-truth guard needs the loaded state as a precondition, and two callers of one store are two orderings, so one path can hide a defect behind a working one.
- **A view that marks its content read as it opens cannot also style from the read flag.** Because the flag is true within a frame and the reader never sees what is new. Snapshot the unread ids before the receipt goes out, render from the snapshot for the life of the view; the server still gets the receipt.

### The encryption-PIN gate

- **If a message names a remedy, the screen owes that remedy, and a remedy gated on a fact from another domain may not be on the screen.** Because the gate told its reader that only a reset restores their conversations while showing no reset. `isFirstSetup` is a server fact (no verifier row for the account, from `pin-status`) and `local_state_unopenable` is a local one (this device's own blob fails its AEAD tag); `PinModal` gates both exits on the server's answer, so a state the server calls new and the disk calls damaged is a softlock. That pair is reachable: `handlePinReset` POSTs the server half and then runs `resetDeviceAsFresh`, which can fail alone.
- **One `applyPinFailure` dispatches every login failure, and it reads `provesLocalStateExists`, not `isRecoverableWithOldPin`.** Because the two handlers a person reaches by typing never cleared the flag while the stored-PIN one did, and the two predicates part company on `pin_mismatch`, where reusing the recovery predicate would call a device holding nothing "not a first setup" on a plain typo. A column or predicate is only evidence for the question it was written to answer. Enforced by: source test `frontend/src/lib/components/layout/pinFirstSetupRefuted.test.ts`.

## See also

- [frontend/architecture](frontend/architecture.md) (Svelte 5.59 action and effect ordering), [frontend/modules/auth](frontend/modules/auth.md) (native prompts, the PIN gate).
- [frontend/design-reference](frontend/design-reference.md#user-visible-text-shows-outcomes-never-internals-owner-2026-10-31), [frontend/controls](frontend/controls.md), [frontend/section-navigation](frontend/section-navigation.md#closed-2026-10-14---the-final-shape-do-not-reopen).
- [frontend/guided-help](frontend/guided-help.md), [frontend/modules/video-player](frontend/modules/video-player.md#the-sound-state), [frontend/modules/reels](frontend/modules/reels.md), [frontend/modules/posts](frontend/modules/posts.md), [bookings-chantier](bookings-chantier.md), [frontend/web-console-log-audit-2026-10-12](frontend/web-console-log-audit-2026-10-12.md).

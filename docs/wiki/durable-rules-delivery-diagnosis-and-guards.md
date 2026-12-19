# Outbound delivery: reading evidence, fusing code, and the guards that ride with it

This page holds the working rules that came out of delivery defects but apply wherever you diagnose a symptom, merge duplicated code, or write a guard test, plus a few front-end layout and input rules that the same reviews produced. Read the first two sections before you declare a cause or fuse "duplicate" call sites, and the last two before you write a layout guard or a regex.

## Where the code is

- `frontend/src/lib/mls-client/` and `frontend/src/lib/composables/useChannelWorkspaces.svelte.ts` (the distribution-group entrance), `frontend/src/lib/utils/chat/` (outbox flush).
- `frontend/src/lib/utils/logoAccent.ts` (`accentFromPixels`), `frontend/src/lib/components/layout/pageColumn.test.ts`.
- `.github/scripts/tests/control-characters.test.mjs`.
- Design tokens and layout rules: [design-reference](frontend/design-reference.md).

## Rules

### Diagnosing

- **A cause is not established until the thing that would have produced the symptom is shown to have run at all.** Because a loud `SecretReuseError` next to a missing notification belonged to a silent frame travelling beside the message. The tie must be an identifier (here the push's `queuedMessageId`), not a plausible story, and the first question about a missing notification is whether anything was ever sent.
- **A green row's verdict means what that row asserted, and "it passes" is not a mechanism.** Because a campaign row that force-stops the app passes since nothing was owed (the framework drops the push), which says nothing about a killed app's push. Before using a green row as evidence, read what it asserts.
- **A defect's cause is often in the row that did not reproduce it.** Before theorising from the failures, find the nearest case that should have failed and did not; the negative case turns a correlation into a mechanism.
- **Before believing an asymmetry between two clients, ask what each holds in memory that neither holds on disk, and reload.** Because the device that made an edit kept showing a quote from an in-memory field the write had not touched, so a storage loss looked like a peer-side defect.
- **When you find a row that appears more than once, count its writers before believing a cause.** Because the multipliers can be invisible from the client; a server-side count (one commit, one membership row, one archive entry) settles it.

### Fusing code and gating

- **A count of call sites is not a count of implementations, and only the second is a duplicate path.** Before fusing N sites, name what would be deleted; if the answer is "a call", there is nothing to fuse. Because the outbox's eight "sites" all reach one `runFlush` holding every gate.
- **A gate answers "may I send" and a trigger answers "now": do not bind a flush to a gate opening.** Because binding it to `canFlush` opening fires it before the connection exists; only the offline promotion knows "now". See [chat-outbox-sending](frontend/modules/chat-outbox-sending.md).
- **When the call is already one, look at what surrounds it: the duplicate is the precondition.** Fuse copies of "is it private, has the viewer access, is there an MLS client, what do I say if not" into one entrance whose parameters are what genuinely differ, and let a spec assert the number of entrances. Because drifted copies stayed silent when they declined, and a skip is indistinguishable from a pass that never ran unless every declining moment logs. See [channel-encryption](protocols/channel-encryption.md#the-sequel-the-call-was-already-one-the-precondition-was-three-g-d1-2026-09-13).
- **When two sites ask the same question, the question is a named predicate, not a condition each writes for itself.**

### Layout

- **Clamp lines, never crop in pixels against a line box.** Because `max-h-[2.75rem] overflow-hidden` stops mid-line; `line-clamp-N` cuts on a boundary and draws the ellipsis.
- **Put the clamp on the container, not on a paragraph.** Because a `-webkit-box` clamps everything inside it as one run, while clamping the first paragraph alone renders each separately.
- **Do not `truncate` a wall of proper nouns; clamp it and add `[overflow-wrap:anywhere]`.** Because truncate cuts mid-word with no way to read the rest, a clamp is a maximum, and one unbroken token has no break opportunity and widens its grid column.
- **`position: fixed` is the viewport only while no ancestor claims it: portal the overlay, never delete the ancestor's transform.** Because a non-`none` `transform` (also `filter`, `backdrop-filter`, `perspective`, `contain`, `will-change`) makes the ancestor the containing block of every fixed descendant, and a hover can set it (intermittent on desktop, sticky after a tap on touch). The ancestor's transform is somebody's deliberate affordance.
- **A guard for a defect that depends on what is above the call site must read source, scoped to a subtree where the transformed ancestor is proven.** Because a test that mounts the component alone cannot see it, and sweeping a CSS prefix shared by a scrim, a click-catcher and a modal mixes three jobs.
- **The page-column guard is a number, never a list of pages: `mx-auto` with a max-width of 640px or more is a page column.** Because the width can live in a shared view that two routes render, a list of names goes stale, and below the line nothing is asserted so a narrow centred card needs no exemption. The scan collapses whitespace before matching because a class attribute can span lines. Enforced by: `frontend/src/lib/components/layout/pageColumn.test.ts`.
- **When an invisible defect is never reported, the test pins the refusal.** Because a white accent bar derived from a logo is not wrong-looking, it is unseen. `accentFromPixels` refuses near-white, near-black, near-grey and near-transparent pixels and returns `null` (the caller falls back to the association colour); a pixel is refused, never corrected to a "closest usable colour" the logo does not contain. Enforced by: `frontend/src/lib/utils/logoAccent.test.ts`.
- **Score hue bins together with their neighbours.** Because a bin edge is an arbitrary line through a real colour, so one solid brand hue split in half loses to a smaller rival.
- **A test that cannot fail is the defect, not the guard.** Because a sweep over 120 pixels of one exact hue lands in one bin whatever the edges are, and a rival at one third wins neither way; check that the guard fails when the thing it guards is broken.

### Control characters

- **A control character in a regex matches nothing and says nothing; `control-characters.test.mjs` is the guard and has no allowlist.** Because a text edit can turn `\b` into a literal backspace (0x08) that looks right in diff, review and every editor, and a test that then matches nothing passes (an empty tag array made `tags.some(...)` false). Every legitimate use has a spelled escape (`\x01`) producing the same value.
- **The guard enumerates no subject files: it reads what git would keep, including untracked files (`--others --exclude-standard`).** Because a list of subjects is a list somebody adds to without telling the gate, and without `--others` a file being written for the first time is invisible until one commit too late.
- **Read the bytes, never `regex.source`.** Because `source` returns text that parses back to the same regex, so a raw 0x08 comes out as its escape and nothing is left to find.

## See also

[design-reference](frontend/design-reference.md), [chat-outbox-sending](frontend/modules/chat-outbox-sending.md), [channel-encryption](protocols/channel-encryption.md), [testing-methodology](testing-methodology.md), [history-reconciliation](protocols/history-reconciliation.md).

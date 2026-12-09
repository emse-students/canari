## P3 - SvelteKit 3: what the audit of #2613 left open (2026-10-28)

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.2`, shipped)._

_2026-12-09: retargeted from `1.9.2` (shipped 2026-12-09)._

An audit of the SvelteKit 3 upgrade (#2613) read kit 3.1.0 against 2.70.3. Its two P2s are fixed (a page crash: #2656; a `goto` to a path with no route: [architecture](../frontend/architecture.md#a-path-no-route-matches---apppath-for-code-gotoapppath-for-the-rest)). What it found and nothing has fixed, each with what would close it:

1. **`version.pollInterval: 0` does not stop Kit 3's version check** (read in `client.js`: a `visibilitychange` to visible and every window `focus` call `updated.check()`, outside the poll). So every resume of a tab or of the app fetches `/_app/version.json` once; the comment in `kit.config.js` claimed the opposite and was corrected. Not a defect while the fetch is cheap - but it IS a second owner of the stale-build question `staleBuild.ts` answers. **Closes** when `staleBuild` reads `updated.current` (one owner) or the fetch is measured and accepted here.
2. **The history-state format changed** (`sveltekit:metadata`): one Back after a deploy onto an entry written by the OLD build changes the URL and not the page (read, not reproduced). **Closes** with one reproduction on dev across a pre-release, then either nothing (it heals on the next navigation) or a reload on an entry without the new metadata.
3. **`reset: false` replaced `noScroll`/`keepFocus`** and changes where Back leaves focus and scroll on the `/posts` tabs - moot today, the feed scrolls in its own container. **Closes** if a page ever scrolls the document.
4. **adapter-node 6 derives the origin from `https` + `Host`**; no SSR code reads `url.origin` today ([architecture](../frontend/architecture.md#sveltekit-3-and-adapter-node-6-2026-10-27)). **Closes** the day something does: verify the derived origin behind nginx first.
6. **A shallow `goto` replaced `replaceState`**, and it is async, runs `beforeNavigate` / `onNavigate` / `afterNavigate`, and can abort a navigation in flight. Guarded: the root layout (x3), `AppSidebar`, `CameraScreen`, `ChatBackgroundService`, `unsavedChanges`. NOT guarded: `reels/ReelCapture.svelte`'s `afterNavigate` (a shallow update resets `leaving`), `calendar/+page.svelte`'s `afterNavigate` (re-reads `?association=` on a shallow update), and the shop's `onMount` shallow `goto` (can abort the navigation that is landing). **Closes** with each guarded on `nav.shallow` or shown harmless by a test.
7. **The checkout return still learns from failure** (`navigate` in `hooks.client.ts` assigns `window.location.href` when `goto` fails). Its targets are `AppPath` now, so a missing route is not what it catches; what is left is a navigation failing for another reason on the payment return, never observed. **Closes** with one payment return read on a device, then `gotoAppPath` without the catch.
8. **Kit 3.1.0 names no route for a crash before the first client navigation** (`initialize` builds the event from the state before assigning it), worked around in #2656 by matching `event.url`. **Closes** when an upstream fix lands - worth reporting to sveltejs/kit. Kit also leaves `page.status` at 500 after a crashed page recovers through a same-address navigation; only `+error.svelte` reads it.

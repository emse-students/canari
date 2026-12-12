## P3 - The form fill page opened from the manager or the editor has a Back arrow that lands on the feed, not where the reader was

target: 1.10.2

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

"View the form" in the form manager called `window.open(..., '_blank')`, which the iOS WKWebView ignores
(found 2026-12-01 on the iPhone 12, [sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)).
Fixed: `openFormView` (`frontend/src/lib/forms/openFormView.ts`) navigates in place in the native shell and
opens a tab on the web; the form editor's "Voir le formulaire" does the same on every path (after a save that is logged at error if it fails). The other
`window.open` sites were audited: the calendar button is already guarded by `isTauriRuntime`, and the
sibling-site opener goes through the system browser on the native shells.

**Read on the iPhone 12 (1.10.1-alpha.3, dev, 2026-12-11, [verdicts](../device-readings-1-10-1-iphone.md)): the fill page opens in place (PASS), the Back arrow does not return to the manager (FAIL).**
From Menu > Forms > "My forms", "View the form" opened the fill page in the app; Back landed on the Feed.
Cause: `leaveForm` in `frontend/src/routes/forms/[id]/+page.svelte` goes to `?redirect=` and defaults to `/posts`, and neither `formViewHref` (`frontend/src/lib/forms/publish.ts`) nor `openFormView` adds one, so the docstring's "the Back arrow returns to the manager" is not true.

**To build:** `openFormView` and the editor's "Voir le formulaire" pass the page they were opened from (`/forms` or the editor path) as `?redirect=` on the native shell, with a test that the href carries it; then re-read on the iPhone (manager and editor).

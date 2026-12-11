## P3 - Reading owed - the iOS app's "View the form" opens the form in place

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12 with a dev account that owns a form
reading-procedure: Tap "View the form" in the manager, then in the editor; PASS = the fill page opens in place in the app and Back returns to the manager.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

"View the form" in the form manager called `window.open(..., '_blank')`, which the iOS WKWebView ignores
(found 2026-12-01 on the iPhone 12, [sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)).
Fixed: `openFormView` (`frontend/src/lib/forms/openFormView.ts`) navigates in place in the native shell and
opens a tab on the web; the form editor's "Voir le formulaire" does the same on every path (after a save that is logged at error if it fails). The other
`window.open` sites were audited: the calendar button is already guarded by `isTauriRuntime`, and the
sibling-site opener goes through the system browser on the native shells.

**The reading that deletes this entry**: on the iPhone, "View the form" in the manager AND "Voir le formulaire" in the form editor open the fill page and Back returns
to where the reader was; then the form-answer draft reading that was blocked by it.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the iPhone 12 (dev build), as a test account holding a form, open the form manager and tap "View the form". PASS: the fill page opens in place in the app.
2. Press Back. PASS: the reader returns to where they were (the manager).
3. Repeat with "Voir le formulaire" in the form editor, then take the form-answer draft reading that this blocked (type an answer, reload, the draft is restored).

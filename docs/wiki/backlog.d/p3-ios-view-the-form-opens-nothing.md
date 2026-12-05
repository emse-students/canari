## P3 - in the iOS app, the form manager's "View the form" opens nothing

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found on 2026-12-01 on the iPhone 12 (`1.8.4-alpha.9`) while taking the form-answer draft reading
([sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)).
Tapping "View the form" in the form manager does nothing: there is no navigation, no new view and no
error. `openView` in `frontend/src/lib/components/forms/FormsManagerList.svelte` calls
`window.open(formViewHref(...), '_blank', 'noopener')`, and the app's WKWebView opens no window for
it. The call came with #3454 (2026-11-13), so this is not a 1.8.4 regression. On the web, the same
button opens the form in a new tab.

**Fix:** in the native shell, an in-app path should navigate in place (or go through the shared
`openExternal` helper in `frontend/src/lib/utils/openExternal.ts` when a new context is really
meant). Then audit the other `window.open(..., '_blank')` call sites of in-app paths for the same
defect. **Test:** a component test that mocks the native platform and asserts that "View the form"
navigates; then one look on the iPhone.

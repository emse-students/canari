## P3 - a cold-loaded profile or feed omits live replay posts until an in-app navigation

target: 1.10.2

Found 2026-12-12 on dev `1.10.1-alpha.5` while taking the profile Publications reading ([verdicts](../device-readings-1-10-1-web-alpha5.md)). A person's live-replay post (22 hours old) is absent from the feed, from the profile preview and from the dedicated `/profile/<id>/posts` list after a COLD full-page load of those pages; after an in-app (SPA) navigation the same post appears in the feed and in the preview. Measured twice on cold loads.

Probable cause, not yet proven: `serverLiveReplaysMode()` answers `'off'` until `/api/version` has answered (`appVersionCheck.svelte.ts`), so the first read of the list omits `withReplays`, and `ProfilePostsSection` does not re-read when the mode changes (`PostCard.svelte` also hides a replay by that mode). To fix: make the first read wait for the mode, or re-read on its change, and pin it with a test on the section; the same check applies to the feed's first read. The Publications section itself otherwise passed.

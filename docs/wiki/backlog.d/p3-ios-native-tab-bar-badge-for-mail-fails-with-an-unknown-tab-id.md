## Reading owed - the iPhone cold start logs no `[NativeTabBar] badge failed: unknown tab id: mail`

target: 1.9.0

Built 2026-12-05 in #4453 (merged; in `1.9.0-alpha.1`, so the reading can be taken on that pre-release). Cause: the badge effect of `NativeTabBar.svelte`
iterated `places`, which leads the bar - when the Mail gate opens a few hundred ms after the page loads,
`places` gains `mail` while `configure()` is still drawing glyphs and has not yet handed the 5th tab to
`configureTabBar`, so `setBadge('mail')` reached a bar holding 4 tabs. The effect now sends a badge only
for ids in `configuredIds`, set once the plugin answered the configuration; the answer bumps
`configurations` and the effect runs again for the new tab. Pinned by `NativeTabBar.svelte.test.ts`
(a held reconfiguration receives no `mail` badge, and receives it once released); mechanism in
[mobile](../frontend/mobile.md).

Reading that closes it: on the iPhone, cold start with the Mail gate open on a build carrying the fix -
the in-app log has no `badge failed: unknown tab id` line, and the Mail tab shows its dot when unread.

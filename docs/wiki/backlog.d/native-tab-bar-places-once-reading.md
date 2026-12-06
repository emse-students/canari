## Reading owed - the iOS native tab bar ends every cold start with the Mail tab, never with the web bar

target: 1.9.0

Built (2026-12-06): `NativeTabBar.svelte` reads `places` once per configuration, runs one pass at a
time, and rebuilds whenever `places` differs from what the bar holds (`configuredIds`), during a pass
or after it ([mobile](../frontend/mobile.md#the-native-ios-tab-bar)). It closes the two variants read on
the iPhone 12 with `1.9.0-alpha.2`: the bar left at four tabs for the session when the Mail gate
opened during the mount's configuration, and a `TypeError` that handed the bottom to the web bar when
it opened while the glyphs drew.

The reading, on the bench iPhone 12 with the first pre-release carrying it, an account whose Mail tab
is shown: ten cold launches and one cold start from a notification, each ending with FIVE tabs (Mail
included, its dot when the inbox has unread mail). The in-app log never carries
`the native tab bar could not be configured`; the native log (`python -m pymobiledevice3 syslog
live`) may still show `TabBarOverlay apply tabs=4` then `apply tabs=5` - that rebuild is
[its own entry](native-tab-bar-mail-mode-at-cold-start.md) - but its last `apply` is `tabs=5`.

**Known and accepted, named so the reading does not mistake it.** A rebuild the plugin REFUSES once
the bar is native (a re-place or a re-colour) is logged at error level (`configuration failed - the
bar keeps <ids>`) and NOT retried until the next change of `places` or of the theme: the bar keeps
its last good list meanwhile. One such line in the reading is a finding, not a pass. A refusal of the
mount's first pass still hands the bottom to the web bar; one after a pass succeeded keeps the native
bar, because two bars are worse than one with a stale list.

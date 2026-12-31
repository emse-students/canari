## P2 - Reading owed - iOS: share-suggestion photos, the live system theme, and no sender in the person row

target: 1.12.6
deferred: 2026-12-31 hardware-absent: the bench iPhone is not detected over USB (usbmux lists no device); the code is built and pinned by unit tests, only the phone can judge it.

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone with this build. (1) Share sheet of Photos: the Canari suggestions each show a picture (a face or a logo when held, else the indigo initials disc), never an empty grey circle. (2) With the theme on "system", switch the phone between light and dark from Control Center while Canari stays open: the app follows within a second, and the keyboard and tab bar with it. (3) Sign in, receive a DM from a second account, sign out, reopen the share sheet at 30 s and 5 min: the sender is not offered in the person row. PASS of each deletes its part; a failure of (1) or (2) is a defect to fix in the code named below.

Built in the pull request that carries this entry, compiled by CI only:

- **Suggestion pictures** ([sharing](../frontend/sharing.md#share-suggestions-ios---lot-s5)): `ShareSuggestions.donate` sets an `INImage` on `speakableGroupName` (cache of the notification extension in the App Group, one public fetch for a media object, else the initials disc). A person's photo appears only once the extension or the app has cached it (24 h); the plugin holds no push secret to fetch it itself.
- **Live system theme** ([android-ios-parity](../frontend/android-ios-parity.md#the-system-theme-on-ios-is-read-at-start-only)): `canari_ios.mm` posts the SCREEN's interface style as `canari:system-theme` (scene trait observer on iOS 17+, plus every activation and page load for iOS 16); `themeStore` follows it in the `system` preference. If a switch is not followed, the syslog line `[CanariIOS] system theme published` says whether native saw it.
- **No sender in the person row** (`NotificationService.messageIntent`, `suggestionType: .none`): the system keeps a suggestion that `INInteraction.delete` and `deleteAll` answered success for, so the sender is never offered. Failed reading three times before this build (2026-11-24, 11-26, 12-11); if a person still shows with a donation made by this build, the system cache outlives the opt-out. The stale "Canari Test Alpha" tile is its own entry ([reading-owed-ios-share-sheet-stale-alpha-tile](reading-owed-ios-share-sheet-stale-alpha-tile.md)).

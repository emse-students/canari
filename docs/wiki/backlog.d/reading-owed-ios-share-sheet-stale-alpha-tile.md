## P2 - Reading owed - iOS share sheet: no stale tile after a sign-out, suggestion photos, live system theme

target: 1.12.6
deferred: 2026-12-27 owner-decision: owner, 2026-12-27, "Reporter encore a la 1.12.5" (not a regression).
deferred: 2026-12-27 hardware-absent: the bench iPhone is not detected over USB, so no iOS reading can be taken.
deferred: 2026-12-31 hardware-absent: the bench iPhone is still not detected over USB on 2026-12-31 (usbmux lists no device), and the stable moves to 2027-01-01 by owner decision; no iOS reading can be taken before it.

_2026-12-27: moved to `1.12.5` owner, 2026-12-27: "Reporter encore à la 1.12.5" (the bench iPhone is not detected). Not a regression._

Deferred from 1.12.3 (owner, 2026-12-23): the bench iPhone was not reachable over USB; not a regression.

_2026-12-21: retargeted from `1.12.1` by the owner: the bench iPhone was off that evening and the stable shipped read on the Mi 9T and dev ([decision](../decisions/2026-12-21/stable-1-12-1-without-the-iphone.md)). Not a regression._

_2026-12-23: deferred again, to `1.12.3`, by the lead: the bench iPhone was still not connected ([decision](../decisions/2026-12-23/stable-1-12-2-deferred-readings.md)). Not a regression._
reading-bucket: E
reading-when: next-alpha
reading-procedure: ALSO (1) share sheet of Photos: each Canari suggestion shows a picture (face, logo or the indigo initials disc), never an empty grey circle; (2) theme on "system": switch the phone light/dark from Control Center with Canari open, the app follows within a second; (3) a sender who DM'd the signed-out account is not in the person row at 30 s and 5 min. Then: On the bench iPhone with this build, sign Alpha in, receive two DMs, share a photo from Photos, sign Alpha out, reopen the share sheet at 30 s and 5 min: no tile of the account is offered. PASS deletes this entry; a tile that survives a reinstall is the system own contact learning, recorded in device-traps-ios.md, and the entry is deleted.

Read on `1.11.2-alpha.1`; already in the baseline, so not a regression. **Audit, no defect left in the code:** every donation Canari makes is deleted at sign-out (`ShareSuggestions.clearMessageNotifications`: the NSE's group, then `INInteraction.deleteAll`), the NSE erases its own for an account no longer signed in, and its sender and group `INPerson`s carry `suggestionType: .none` since #4974, so no new contact tile can be learned. The tile read on alpha.1 can therefore only be a residue learned by the system BEFORE that fix, which no app call removes; this entry says whether it is.

**Procedure (bench iPhone, build with #4974, passcode held outside the repo):** sign Alpha in, receive two DMs from another account (banners shown), share a photo from Photos to see the people row, sign Alpha out, reopen the share sheet at 30 s and 5 min. PASS (no tile of the account): delete this entry. A tile that persists though no donation of the current build named it: reinstall the app once and read again; if it survives, it is the system's own contact learning (not ours to clear), record it in `device-traps-ios.md` and delete this entry.

Built in the pull request that carries this entry, compiled by CI only:

- **Built, suggestion pictures** ([sharing](../frontend/sharing.md#share-suggestions-ios---lot-s5)): `ShareSuggestions.donate` sets an `INImage` on `speakableGroupName` (cache of the notification extension in the App Group, one public fetch for a media object, else the initials disc). A person's photo appears only once the extension or the app has cached it (24 h); the plugin holds no push secret to fetch it itself.
- **Live system theme** ([android-ios-parity](../frontend/android-ios-parity.md#the-system-theme-on-ios-is-read-at-start-only)): `canari_ios.mm` posts the SCREEN's interface style as `canari:system-theme` (scene trait observer on iOS 17+, plus every activation and page load for iOS 16); `themeStore` follows it in the `system` preference. If a switch is not followed, the syslog line `[CanariIOS] system theme published` says whether native saw it.
- **No sender in the person row** (`NotificationService.messageIntent`, `suggestionType: .none`): the system keeps a suggestion that `INInteraction.delete` and `deleteAll` answered success for, so the sender is never offered. Failed reading three times before this build (2026-11-24, 11-26, 12-11); if a person still shows with a donation made by this build, the system cache outlives the opt-out. The stale "Canari Test Alpha" tile is its own entry ([reading-owed-ios-share-sheet-stale-alpha-tile](reading-owed-ios-share-sheet-stale-alpha-tile.md)).

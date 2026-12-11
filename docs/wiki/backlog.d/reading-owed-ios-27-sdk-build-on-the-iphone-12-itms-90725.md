## Reading owed - the iOS 27 SDK build (#3813, `xcode-27`) read on the iPhone 12, and an upload without ITMS-90725

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12 account with a received photo; web seat --fake-media calling it
reading-procedure: (1) open a received photo and try every save surface; PASS = a surface saves to Photos or none exists (closes gallery). (2) web seat calls the iPhone; PASS = CallKit rings and the call connects. (3) `gh run` log of the latest App Store job has no ITMS-90725. The Face ID part needs a human face: owner's-hand, considered passed.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: the Face ID part needs the owner's face: owner's-hand reading, considered passed per the 2026-12-07 decision._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-25: moved to 1.8.1 when 1.8.0 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**What Apple said.** The upload of build `100700011` (`1.7.0-alpha.11`) was accepted with the
warning ITMS-90725: it was built with the iOS 26.2 SDK, and from April 2027 App Store Connect
accepts only uploads built with the iOS 27 SDK (Xcode 27 or later). Nothing is refused today.

**Where the 26 pin lived.** Two jobs ran on `macos-15` and REQUIRED Xcode 26 through
`maxim-lobanov/setup-xcode` with `xcode-version: '^26.0'`: `build-ios` in
`.github/workflows/ios.yml` (the `runs-on` line and the "Select Xcode 26" step, whose comment
explains why the pin is REQUIRED, not merely allowed: an older toolchain silently builds the classic
tab bar without Liquid Glass) and `compile-ios-app` in `.github/workflows/ci.yml` (same pin, same
reason).

**What the runner offers, verified 2026-11-18** in `actions/runner-images` (read with `gh api`):
the repository README (last changed at `2cdd82f39871`, 2026-11-03) lists an "Xcode 27" image,
arm64, under the labels **`xcode-27` or `xcode-27-xlarge`**, still badged **preview** and linked to
the announcement "Xcode 27 is now available as a public preview" (runner-images issue 14404) - not
yet the generally available state a later GitHub post announced for 2026-10-15. Its software list,
`images/macos/xcode-27-arm64-Readme.md` (last changed at `c0f5743aeac9`, 2026-11-09): macOS 27.0.1,
image version `20261104.0337.1`, Xcode 27.0, 27.1 (the default) and 27.2, and the iOS SDKs 27.0,
27.1 and 27.2. The same README announces that the default OpenSSL moves from 3 to 4 on that image.

**What is built (pull request `ci/ios-27-sdk`, #3813).** Both jobs run on
`runs-on: xcode-27` and REQUIRE `xcode-version: '^27.0'` (the setup action still pinned by SHA),
the comments rewritten with both reasons (ITMS-90725, Liquid Glass); `ios-compile-job.test.mjs`
now asserts the pull-request compile names the SAME runner and the SAME pin as `ios.yml`
([cicd](../cicd.md#the-ios-toolchain-is-pinned-xcode-27-since-171)). The pull request's own
`compile-ios-app` run is the compile proof on the iOS 27 SDK.

**The native code, read for the iOS 27 SDK on 2026-11-18.** Deployment target `16.0` everywhere in
the pbxproj and `SWIFT_VERSION = 5.0`: neither raised, nothing requires it. The app already runs the
scene lifecycle Apple announced as mandatory after iOS 26 (tao's `TaoSceneDelegate`, hooked in
`canari_ios.mm`), so that requirement is met. No `keyWindow`, `UIScreen.main`, `statusBarFrame`,
`UNNotificationPresentationOptionAlert` or `kSecUseOperationPrompt` use; the one deprecated call,
`applicationIconBadgeNumber` in `canari_push.mm`, sits in the unreachable pre-16 branch of an
`@available(iOS 16.0, *)` and does not warn at a 16.0 target. No target treats warnings as errors.

**What is still owed, and only this** (everything else is read, below): on the iPhone 12, from
TestFlight, on the next pre-release -

- **gallery** - a received photo saved to the Photos library. On `1.8.1-alpha.1` no "save to Photos"
  action was found: the photo viewer's Download opens the Files save sheet (the dialog plugin). The
  reading first finds which surface calls the gallery plugin's save on iOS; if none does, that is the
  answer, and this item closes on it;
- **biometric** - the app unlocked by Face ID (needs a human face at the bench phone);
- **CallKit** - a ring and an answer (needs a call partner with media).

**Why `1.7.1` and not `1.8.0`** (lead decision, 2026-11-18, reversible): the signed path (keychain,
archive, export) is proven on `xcode-27` by the dispatched `ios.yml` run 44278923984, so the move
needs no version of its own - its readings ride the first `1.7.1` pre-release. Charter: principle 8
(durability).

**2026-11-24, `1.8.0-alpha.6` ([iPhone 12 sitting](../device-verification.md#the-readings-of-2026-11-24-180-alpha6-iphone-12-the-dm-thread-again-the-composer-the-ios-27-sdk-build-the-broadcasters-column-the-voice-note-the-sign-out-row)): the upload is READ, PASS; the build is READ in part, PASS so far.** The alpha.6 App Store job built with Xcode 27.2 and `iPhoneOS27.2.sdk` (run 45347022816): `UPLOAD SUCCEEDED with no errors`, build 100800006, no `ITMS-90725` line. On the iPhone 12 the TestFlight update installed and launched; the glass tab bar is drawn and switches places with its unread dots (system_components); the MLS key unlocked on a relaunch with no PIN prompt (keystore); a MiConnect sign-in opened the identity provider in the in-app browser and came back (customtabs); the share sheet lists Canari. **Still owed on the iPhone:** biometric (Face ID), notification (a push decrypted with the app killed, and its tap), dialog (file picker, save sheet), gallery (a received photo saved to Photos), opener (an ecosystem site in Safari), CallKit (a ring and an answer).

**2026-11-25, `1.8.1-alpha.1` (iPhone 12): the upload PASS again, and every surface but three PASS.** The
App Store job built with Xcode 27.2 and `iPhoneOS27.2.sdk`; `UPLOAD SUCCEEDED with no errors`, no
`ITMS-90725` anywhere in the run's log. Read on the phone: the glass tab bar drawn, switching places,
with its unread dots (system_components); a relaunch straight to the feed with no PIN prompt
(keystore); a DM pushed with the app KILLED, decrypted by the extension, shown with the sender's face,
and its tap launching the app on that conversation (notification); "Our other sites" opening MiGallery
in Safari (opener); the native document picker and the native save sheet (dialog). customtabs was read
on `1.8.0-alpha.6`. Owed: gallery, biometric, CallKit (above).

**2026-11-25, `1.8.2-alpha.1` (written down 2026-11-30): the upload PASS again** (Xcode 27.2, no
`ITMS-90725`); on the phone the glass tab bar and the relaunch with no PIN prompt PASS, the Files save
sheet as expected. **Still owed:** gallery, biometric, CallKit.

**2026-11-30, `1.8.4-alpha.6` (build 100800406), iPhone 12: the Xcode 27 build ran a whole day of readings with no regression** (the glass tab bar drawn with its unread dots, camera capture, the native keyboard, a notification tap from the lock screen into the app, the sign-in sheet and its consent alert). **Still owed, unchanged:** gallery (no "Save to Photos" action was seen in a chat photo's viewer, only the download glyph), biometric (Face ID: a human face), CallKit (a ring and an answer with a call partner).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Gallery: on the iPhone 12 from TestFlight, open a received photo in the viewer and look for every save surface (share sheet, long press, Download). PASS: either a surface that saves to Photos works, or none exists, which closes the item with that finding.
2. CallKit: a ring and an answer on the iPhone 12 with a test account calling from a rig web seat with media. PASS: the CallKit UI rings and the call connects.
3. Biometric (Face ID) needs a human face at the phone and cannot be driven from the bench; the lead records the part as not drivable and decides.
4. Check the latest App Store job log (gh run): PASS no `ITMS-90725` line.

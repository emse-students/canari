# Phone layout audit - tools, rules in force and what is not covered

How the Mi 9T and the iPhone 12 are compared for layout, safe areas and text size, and the rules the
audit left in the code. The findings of the first comparison are fixed and live in git and
`CHANGELOG.md`; the cross-platform rules are in [android-ios-parity](frontend/android-ios-parity.md),
the build for the bench in [mobile](frontend/mobile.md#a-build-for-the-phone-on-the-bench), and the
readings per device in [device-verification](device-verification.md).

## Where it lives

- [`tools/phone-bench/`](../../tools/phone-bench/bench.py): `bench.py calibrate|tabs|scroll|startup|weight`,
  `tour.py` (15 screens, each proven by an expected text), `crawl.py`, `overlays_ios.py` (the iPhone's
  overlays from the accessibility tree).
- [`tools/ios-device/`](../../tools/ios-device/ios.mjs): the iPhone over WDA.
- `viewports.mjs` (cross-client harness): the logged-in W1 browser is resized over CDP and every static
  route audited at 12 sizes (280 to 1920 px, landscape, text zoom 150 % and 200 %). Class `H` is
  horizontal overflow, `T` a small tap target, `Z` a control whose drawing lands in a neighbour's
  `.tap-target` box.
- `insets.mjs`: the real WebView's safe areas over CDP. `bun insets.mjs --mode ios --ios` reads the
  iPhone over `pymobiledevice3 webinspector cdp --port 9444` (run the bridge first; it needs a BENCH
  build, `ios.yml` with `local_url`). `pymobiledevice3 syslog live` reads the iPhone's native log with
  no Mac (`CanariIOS` lines).
- Screenshots stay in the rig's state dir, never in the repo (they show a campaign account).

## Read this before any number

- **A debug Android build is not an Android verdict.** Android startup and smoothness numbers from a
  `DEBUGGABLE` APK (hundreds of MB) must not be read as a defect until a release APK is installed;
  installing one on the Mi 9T changes the keystore and loses the A1 MLS enrolment.
- **Two different clocks.** Android `dumpsys gfxinfo` is the renderer's frame time and `screenrecord`
  sends nothing while the screen is still (take a `screencap` baseline); the iPhone is an MJPEG stream
  from WDA at about 28 frames/s and cannot resolve smoothness.
- **Harness floor.** `adb input tap` returns in about 50 ms; a WDA tap blocks 0.5 to 1.7 s because it
  waits for the app to be idle. Both are "dispatch to first changed frame", so navigation compares as a
  tie within the floor.
- **The Mi 9T draws smaller than standard**: its WebView reports 436 CSS px (1080 px / 2.477, the
  system's display size), not 393. The iPhone is at the standard 390 pt. The iPhone ignores Dynamic
  Type, a decision.
- The per-element accessibility audit is too noisy to trust (the Android dump keeps pages hidden behind
  a modal); verdicts come from screenshots.

## Layout rules in force

- **Design differences between iOS and Android are accepted** (the floating "liquid glass" bar is
  deliberate on iOS); the bar for each screen is "works, fluid, readable".
- **Every route fits at every size and text zoom** (class `H` = 0 from 280 px to 1920 px, 200 % text).
  Touch targets are 44 px; a stacked list takes a real 44 px row, never `.tap-target`.
- **The native iOS tab bar hides while anything covers the screen**, and the composer's attachment row
  fades where it scrolls, because the glass bar otherwise covers "Publier".
- **iOS safe areas**: WebKit reads every `env(safe-area-inset-*)` as 0 on the Tauri shell, so the shell
  publishes the insets itself ([parity](frontend/android-ios-parity.md)). Android's WebView reports top
  34 px in both navigation modes and bottom 24 px with gestures, 49 px with three buttons.
- **The page draws under the status bar and the home indicator**, publishes the top inset like the
  bottom one, and the window ground follows the theme (no black band above the keyboard).
- **The top reads as ONE band**: the SHELL paints its own top padding with the header's surface
  (`:root[data-phone-header]:not([data-banner-up]) .app-shell` in `app.css`; `MobileHeader` sets the
  first attribute while mounted, the layout's banner observer the second). A pseudo-element on the
  header cannot do it because the content column is `overflow-hidden` and clips it. While a banner is up
  the strip stays the page ground. The Android WebView spans the whole screen, so the rule is the same
  there with no native code.
- **The iOS form accessory bar** (up/down arrows and a check, about 45 pt) is removed and the keyboard
  is themed.
- **The "Environnement de test" banner** closes for the session with an X (permanent by design
  otherwise, [dev-environment](infrastructure/dev-environment.md)); on a phone its detail text goes.
- **The PIN modal is a lock screen**, full screen on phones: no title bar (`Modal showTitleBar={false}`,
  the title stays the dialog name), app mark, one title and one line, dots (red and one shake on a
  refusal, honouring reduced motion), 64 px round keys (72 px from 800 px of height) sized by `.pin-key`
  so icon-only keys declare no fifth `ui-icon-button` box, backspace and biometrics inside the pad,
  "Saisie manuelle" and "PIN oublie ?" as quiet links, "Rester connecte" on one row with its explanation
  behind an info button. The cluster is centred with `m-auto` in the scroll region (safe when it
  overflows). There is no auto-submit because a PIN is 4 to 8 digits. The sheet KEEPS the digits typed
  on the unlock keypad when it switches to "choose a PIN" after a reset (6 + 6 = a 12-digit PIN that
  matches nothing): clear with the backspace key first and read the dots.
- **The fullscreen media viewer** (`MediaLightbox`) shows a Back button on every platform, and one tap on
  the image hides the controls (`chromeHidden`); an empty tree after that tap is not "no way out".

## Text size

The Android WebView scales font sizes and leaves lengths alone (measured: root font `32px`, a `1rem`
box `16px` wide, a `20px` declaration computing to `40px`, `text-size-adjust: none` changing
nothing), so anything whose BOX is in `rem` while its TEXT is not is overrun at 200 %.

- `publishTextZoom` (`lib/utils/textZoom.ts`) publishes `--text-zoom` (the root font size over the width
  of a `1rem` box: 2 at 200 % on the phone, 1 on a desktop whose default font was raised, since both
  grow there). `.text-zoom-exempt` undoes it with `zoom` on the glyph alone: Avatar, GroupAvatar,
  AssociationAvatar and the `+N` organiser pill. Reading text is never exempt, a day number included.
- `text-zoom-size-N` and `text-zoom-w-N` (`app.css`) size a box on the spacing scale TIMES `--text-zoom`,
  so a box that holds text grows with it. `lib/styles/textZoomBoxes.test.ts` fails any agenda element
  declaring a fixed square box and a type-scale size together.
- A page's actions drop `shrink-0` and wrap their label (`max-w-full min-w-0`).
- `CanariBrand`'s `fitContainer` MEASURES (bird + gap + the name's width against its parent, the name
  laid out `invisible absolute` when it does not fit) instead of a container query at `8rem`: at 200 %
  the feed shows the bird alone, the chat list the whole name.

## Signing in on a RELEASE IPA, by WDA only

A release IPA has no CDP. The login card's "Connexion externe (service-account)" opens the IdP form in
a system sheet, after an iOS consent prompt ("Continuer"). Type the login, press Return, type the
password, press Return, through `POST /session/{sid}/wda/keys`, values read from `accounts.mjs` inside
the script and never on a command line. **Tapping "Continuer" instead of pressing Return adds a
character to the password each time and the form answers "Mot de passe invalide"**: clear the field with
`\b` keys and retype once. Never the school CAS page. A campaign test account's encryption state does
not carry to the dev estate: its PIN is re-created through "PIN oublie ? > Reinitialiser" as the SAME
campaign PIN (`pin.mjs`), and the dev-estate history of that account is gone. The code is
`signInThroughSheet` ([cross-client-ios](cross-client-ios.md), O9).

## Three-button navigation on the Mi 9T

The phone runs LineageOS: `adb shell cmd overlay enable-exclusive --category
com.android.internal.systemui.navbar.threebutton` switches to three buttons and `...navbar.gestural`
back; either restarts the app, so the PIN is asked again. Android 200 % text is
`settings put system font_scale 2.0`. The verdicts are in [device-verification](device-verification.md).

## Not covered yet

In the order a user meets them: screens that need data (chat and salon views, a post's detail, events,
lists, documents, directory detail, forms answering; create the data on the LOCAL stack only); admin
pages (an admin account on the local stack); the iPhone in landscape and an iPad; the community rail's
empty state on a phone (a two-pane desktop layout with nothing in it; it needs a look with real
communities); message actions and swipe-to-reply overlays; three-button mode past `profile`;
scroll-to-the-end checks; timings on a release-mode Android build. Extend `tour.py` (`SCREENS`) and
`overlays_ios.py`, then read each new screen with `insets.mjs` on both phones.

## See also

[android-ios-parity](frontend/android-ios-parity.md), [device-verification](device-verification.md),
[cross-client-ios](cross-client-ios.md).

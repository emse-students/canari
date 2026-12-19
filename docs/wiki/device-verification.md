# Device verification: what must be checked on a real phone before a release

Purpose: the entry point to everything verified on hardware. Native code (Swift, Kotlin, the Rust shell) is verified by compiling, which proves
nothing about running, so a green CI never closes a native or lifecycle change: a phone does. This is what must be checked, how, and what is known
about each device. It is not the multi-client campaign ([cross-client-testing](cross-client-testing.md): several clients, lifecycles and a damaged
store at once); this page asks "does this native path work on hardware at all", one device and one check.

The history of past readings (per alpha, per sitting, with verdicts) is in git: `git show 72d746cd14:docs/wiki/device-verification.md`.

## The web and dev readings of 2026-12-02 (1.8.5-alpha3): seats on dev and read-only production

A past sitting, kept in git history only (the command above); the plan entries that cite it carry its verdict.

## The pages

| Need | Page |
| --- | --- |
| Which devices, accounts and estates, and the rules a reading follows | [bench](device-bench.md) |
| Commands: install a build, read logs, set a width, rotate, cut the network | [driving](device-driving.md) |
| What a given phone, OS version or tool really does | [Android](device-traps-android.md), [iOS](device-traps-ios.md), [web seats, rig and dev](device-traps-rig.md) |
| The checks, by area | [push](device-checks-push.md), [wake and lifecycle](device-checks-wake-and-lifecycle.md), [sign-in and accounts](device-checks-auth.md), [native shell](device-checks-native.md), [interface](device-checks-ui.md), [media, live and calls](device-checks-media-calls.md), [release](device-checks-release.md) |
| The latest measured values to compare with | [reference values](device-reference-values.md) |
| What is still unread, and what the bench can never settle | [readings owed](device-readings-owed.md) |
| The verdicts of the first `1.11.2` alpha | [readings](device-readings-1-11-2-alpha-1.md) |

## Before a release

1. **Install the build the release ships** on both bench phones (an alpha on dev; never a stable on a bench account: it talks to production) and
   read the build back from the device ([driving](device-driving.md#installing-a-build)).
2. **Take the standing smoke** on both phones: install, cold start, send and receive, feed video, push to a killed app, no error banner
   ([release](device-checks-release.md)).
3. **Take the checks of every area the release changed**, in [the checks](#the-pages). Native-only changes (a shell, an extension, a keystore
   path, an entitlement) always owe their check on the device they touch: the iOS half ships on compilation alone.
4. **Record** what passed (build, device, the log lines seen) in the plan entry of that area; a failure becomes a defect entry carrying the log
   it captured. A stable is refused while a `Reading owed - ` entry targets its version ([cicd](cicd.md)).

## Rules that hold everywhere

- **The bench is the Mi 9T and the iPhone 12, plus web seats; the Pixel 6a is the owner's personal phone, observation only** (owner, 2026-10-11):
  no agent installs, resets, signs in over or drives it.
- **A reading that needs the owner's own hand, or hardware the bench lacks, is closed with its reason and the named test that covers it**
  (owner, 2026-11-18 and 2026-12-07), never queued; a reading the lead can take on the bench is taken, never deleted. A dropped reading is not
  a pass. See [bench](device-bench.md).
- **A check names the log lines that decide it**, and a hand reading is never a verdict by ear or by eye alone.
- **Everything native is verified by running**, because compiling proves nothing about running.
- **Never read a timing on a debug build** (about 10x slower than release), and never read a push test after `am force-stop` (it cancels every
  FCM broadcast) ([Android](device-traps-android.md)).

## See also

[Testing methodology](testing-methodology.md) (why a result may be believed), [cross-client testing](cross-client-testing.md) (the multi-client
campaign), [mobile](frontend/mobile.md) (how the native shells work), [harness README](../../tools/cross-client-harness/README.md) (the rig),
[plan](plan.md#readings-owed) (readings owed), [device-readings-2026-10](device-readings-2026-10.md) (October readings, scheduled for removal).

### Fixed - an Android quick reply the app adopted no longer stays "not sent yet", and Android lint runs in CI

When the app's outbox adopts a quick reply the native handler re-posted as pending, the page now tells the native side, which drops the in-flight record and the pending line (no timer, one lock). Android lint (`lintUniversalDebug`) no longer crashes on the Gradle script and runs in `compile-android-app`; the three real findings it made are fixed ([mobile](docs/wiki/frontend/mobile.md#android-lint-runs-in-ci-2026-12-27)).

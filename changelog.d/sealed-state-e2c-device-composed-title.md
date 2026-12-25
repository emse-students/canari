### Changed - Android composes a salon push title from the names on the phone (OFF)

The Android service now names a salon push from its own sealed copy of the community and salon names when the push carries none, and the Android app states `composedTitlesVersion: 1` on every device registration (web and iOS state 0). Nothing changes until the lead sets `PUSH_DEVICE_COMPOSED_TITLES` once the iOS reader exists ([slice E2c](../docs/wiki/protocols/sealed-names-slice-e2-cd.md#e2c-pr-3-of-4---the-android-reader-built-2026-12-24)).

### Fixed - sign-in and the Lydia payer page open in an in-app tab when the default browser has no Custom Tabs

The Android plugin handed its intent to the default browser, so a default without a Custom Tabs service (LineageOS Jelly) opened the external browser even with Chrome installed. It now pins the tab to a provider (the default if it is one, else Chrome, else any), with the `<queries>` Android 11+ needs (a package-visibility change: https browsers become visible to the app); no provider is logged at error level. See [mobile](docs/wiki/frontend/mobile.md).

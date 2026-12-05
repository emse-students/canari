### Fixed - the notice shade's listing no longer logs a ClassCastException stack on Android 16

Android lists and takes down the notice banners by their tag in the app's own Kotlin, through the same two commands as iOS, instead of the notification plugin's `getActive`, which read every extra as a String ([notice-seen](docs/wiki/notice-seen.md)).

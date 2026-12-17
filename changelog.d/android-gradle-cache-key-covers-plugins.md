### Fixed - the Android build no longer fails on Maven Central 429s after a plugin dependency changes

The Gradle cache key (now one shared action, used by CI and the release) hashes every Gradle file of the app and its plugins, not only the app's, so a plugin's new dependency misses the cache instead of hitting one that lacks it ([cicd](docs/wiki/cicd.md#the-android-release-build-restores-gradle-it-never-saves-it-2026-11-09)).

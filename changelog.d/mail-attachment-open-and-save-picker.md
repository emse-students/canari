### Fixed - a mail attachment can be opened in the app, and saving it says what happened

Tapping a mail attachment on Android did nothing visible: it wrote to Downloads silently, with no toast. Mail now saves through the same reporting path as every download, PDF, image, video and audio attachments open in the app's own viewers without saving, and every download asks where to save wherever the platform has a picker, Android included ([mobile](docs/wiki/frontend/mobile.md#android-specifics)).

### Fixed - on Android, a file handed off while the app is away no longer schedules one upload run per part

At most one run now waits behind the running one, so a 22-part file does not queue 21 empty runs ([hand-off](docs/wiki/services/media-streaming-upload.md#the-hand-off-to-the-phone-when-the-app-is-left-android-2027-01-02-reversible)).

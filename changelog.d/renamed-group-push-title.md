### Fixed - a push for a group whose kind the server could not read is no longer titled with the sender

When the push declared no `isGroup` and carried no group name (always, since sealed names), the banner read the group as a direct message. The Android service, the iOS extension and the app now ask the device's sealed names first, and a held name makes the conversation a group; a push with neither is logged under `[GROUP_KIND]`. See [sealed names](docs/wiki/protocols/sealed-names.md).

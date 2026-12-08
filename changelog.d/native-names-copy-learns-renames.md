### Fixed - a group's push banner carries its new name after a rename made while the app was closed

The native push path now writes the device's sealed names copy when the message it already decrypted is a group name or rename, by the app's own newer-wins rule, under a lock shared with the app. See [sealed names](docs/wiki/protocols/sealed-names.md#the-native-copy-learns-a-name-while-the-app-is-closed-2026-12-09).

### Fixed - an Android push learns the name of a group created while the app was closed

The silent `groupNamed` frame carried its name statement but the native parser dropped it, so a group created while the app was closed had no entry in the device's names copy and its first banner could be titled by the sender. The statement now teaches the copy, live and on replay, through the one decision `NameLesson`. iOS never decrypts a silent peer frame, see [sealed names](docs/wiki/protocols/sealed-names.md#the-native-copy-learns-a-name-while-the-app-is-closed-2026-12-09).

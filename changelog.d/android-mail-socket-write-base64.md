### Fixed - on Android the mailbox signs in again: the native mail socket accepts the page's writes

Android's IPC never carries a raw invoke body, so the native socket refused every write and every sign-in read "Le serveur mail ne répond pas". A write is now one base64 argument on every platform, and a test refuses any command that reads a raw body ([mail-client-transport](docs/wiki/mail-client-transport.md#the-native-socket-tauri)).

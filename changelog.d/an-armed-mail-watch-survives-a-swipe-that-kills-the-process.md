### Fixed - an armed mail watch survives a swipe from Recents that kills the process

On MIUI the swipe killed the process and the restarted service ignored the dead process's pending `PageGone`, so nothing watched although a password copy was sealed; it now resumes the native watch, and its log names commands R8 no longer renames ([lot 4b](docs/wiki/mail-client-transport.md#as-built---lot-4b-the-native-android-watcher)).

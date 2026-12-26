### Fixed - a message push in a chat where this phone had just made a commit shows its text

When the app ended with its own commit made and accepted by the server but not yet merged on the phone, the next push of that conversation could not be read in the background and showed the generic notification. The background catch-up now settles that commit from the server's log, in memory ([protocol](docs/wiki/protocols/mls-protocol.md#background-push-commit-catch-up-never-opened-mobile)).

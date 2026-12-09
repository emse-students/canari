### Fixed - a community invitation card shows its image in the native apps

The thumbnail of a community invite link was a relative `/api/media/public/<id>` path, which reaches no API from the iOS and Android shells (a broken image icon); it is now built by one helper, `publicMediaSrc`, as `GroupAvatar` and the join page do. A card with no image, or whose image fails to load (logged), draws the community's initials. See [sharing](docs/wiki/frontend/sharing.md#which-canari-links-preview-as-what-they-name-2026-11-13).

The sealed-mail-password test no longer fails by chance when random ciphertext happens to contain three letters of the account name.

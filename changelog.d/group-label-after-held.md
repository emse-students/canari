### Fixed - an unnamed group drawn before this device held it no longer says "Groupe" until a reload

A group listed while its state was not on the device kept the generic title after a path that installed it without telling the page (a background join, an idempotent re-Welcome); the next draw now finds it held and reads its member tree, and a group joined in the background notes its tree ([chat-new-conversations](docs/wiki/frontend/modules/chat-new-conversations.md#unnamed-groups-no-name-stored-members-first-names-drawn)).

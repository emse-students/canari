### Changed - a salon push can name its channel by id only, and Android composes the title itself (OFF)

The server can now send a salon push without the community and salon names to the builds known to compose the title from the sealed copy on the phone, and the Android service reads that copy when a push names nothing. It ships OFF (`CHANNEL_PUSH_COMPOSE_TITLE_FROM` unset): nothing changes until the iOS reader exists and the store floor passes it ([slice E2c](docs/wiki/protocols/sealed-names-slice-e2-cd.md#e2c-pr-2-of-4---the-server-names-the-channel-by-id-only-built-2026-12-24-off)).

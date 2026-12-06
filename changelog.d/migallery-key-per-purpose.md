### Changed - core-service and chat-delivery read one MiGallery key each

core-service reads `MIGALLERY_AVATAR_API_KEY` and chat-delivery `MIGALLERY_PREVIEW_API_KEY`, so narrowing one key can no longer cut the other purpose (avatars answered 403 for 18 minutes on 2026-12-06). The shared `MIGALLERY_API_KEY` is still read while its own variable is unset, with a WARN at boot ([legacy-compatibility](docs/wiki/legacy-compatibility.md#the-shared-migallery-key-2026-12-06)).

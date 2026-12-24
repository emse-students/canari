### Fixed - the Lydia Provider pair seeds from the first vault read that answers empty, not from one boot call

On dev the one-shot seed lost the deploy race to the old social-service replica (404) and never retried, leaving Lydia payments off; every read of the pair now seeds it ([decision](docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md#the-seed-decides-from-a-vault-answer-never-from-the-boot-2026-12-24)).

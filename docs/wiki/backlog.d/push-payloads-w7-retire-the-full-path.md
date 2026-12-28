## P1 - push payloads, WP-W7: what is left after the full path went

target: 1.12.5

**Built (2026-12-27, owner: every push is a wake for every device):** chat-delivery sends a token below its wake version nothing (counted `wake-undeclared`), the full send branches and their size diagnosis are gone, social-service sends no `legacyTitle` / `legacyBody` (the neutral title `Canari`, an empty body), and core migration 056 drops `platform_config.push_mode` ([content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27), [legacy row](../legacy-compatibility.md)). The earlier halves (switch, picker, privacy page, entity) are sections 13 and 14 of the same page. No reading on a phone is owed.

**Left, in order:**

1. **The approval line of migration 056** (held, a `DROP COLUMN`): after the adversarial review, the owner or the lead under the 2026-11-03 delegation merges its line in `migration-approvals.txt`, the next pre-release runs it on dev with its backup, and the lead counts `SELECT push_mode FROM platform_config` first (read-only, expected one inert row). It ships in the release AFTER `1.12.4`, which stopped mapping the column; the rollback floor it sets is `1.12.4`.
2. **The `push.mode` constant of `GET /api/version`**: delete it (and `push` from `VersionResponse`) once the estate's `minClientVersion` is at or above `1.12.4`, the first build that does not read it. A configuration the lead turns, then a small pull request.
3. **The native `?: data["title"]` arms** (`CanariFirebaseMessagingService.composeServerNotification`'s caller, `NotificationService.applyServerContent`, `CanariComposeServerNotification`): dead for every notified build since the server sends no sentence. Deleting them needs an Android and an iOS compile, so it waits for a native build; nothing a phone must show.

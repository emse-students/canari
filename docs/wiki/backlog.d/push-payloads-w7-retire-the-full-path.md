## P1 - push payloads, WP-W7: what is left after the full path went

target: 1.12.5

**Built (2026-12-27, owner: every push is a wake for every device):** chat-delivery sends a token below its wake version nothing (counted `wake-undeclared`), the full send branches and their size diagnosis are gone, social-service sends no `legacyTitle` / `legacyBody` (the neutral title `Canari`, an empty body), and core migration 056 drops `platform_config.push_mode` ([content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27), [legacy row](../legacy-compatibility.md)). The earlier halves (switch, picker, privacy page, entity) are sections 13 and 14 of the same page. No reading on a phone is owed.

**Left, in order:**

1. **The approval line of migration 056** (held, a `DROP COLUMN`): after the adversarial review, the owner or the lead under the 2026-11-03 delegation merges its line in `migration-approvals.txt`, the next pre-release runs it on dev with its backup, and the lead counts `SELECT push_mode FROM platform_config` first (read-only, expected one inert row). It ships in the release AFTER `1.12.4`, which stopped mapping the column; the rollback floor it sets is `1.12.4`.

_2026-12-29, the floor reads `1.12.4`: the `push` constant of `GET /api/version` and the native `?: data["title"]` arms are removed ([legacy-compatibility](../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29)); the native half is compiled by CI only, nothing a phone must show. Only item 1 is left, and it is the lead's (the approval line is merged; the next pre-release runs it on dev)._

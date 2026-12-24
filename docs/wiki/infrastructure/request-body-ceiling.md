# A JSON request body may carry at most 1000 leaves

**Fact.** The shared host's AppSec WAF (CrowdSec, Coraza rules) refuses with a **403**, before any service sees the request, a JSON body that flattens to more than **1000 arguments** (`SecArgumentsLimit`, rule message `too_many_args`). We conform to it and do not touch the host ([shared-host rules](../durable-rules-shared-host.md)). The sibling limit, on the size of a body in bytes, is [host-waf-body-limit](host-waf-body-limit.md).

## The counting rule (measured with curl against the host)

- **Every JSON leaf is one argument** (number, string, boolean, null). Objects and arrays do not count.
- **Exactly 1000 leaves pass, 1001 are refused.** Query-string arguments are counted separately.
- The refusal is silent on our side (no log line in any service), and an unaware client sees a retryable 403 and retries for ever.

## Rules in force

- **Bound every array in a body DTO** (`@ArrayMaxSize`), count the leaves of one element, and keep the product at or under 1000, because an unbounded array is a body the WAF can refuse for good. A body that must be larger is split in the client, or carried as ONE compact string (the minesweeper submit sends its move log as `packedMoves`, [minesweeper](../frontend/modules/minesweeper.md); the legacy `moves` array is still accepted for old builds, [legacy-compatibility](../legacy-compatibility.md), as an `exemptProperties` entry until the shim goes).
- **The poster entries body is at most `POSTER_ENTRIES_MAX` = 333 entries** (three leaves each, 999); the client sends the list in chunks of 330 (`chunkForLeafBudget`).
- **A post body** carries at most `POST_ATTACHMENTS_MAX` (10) entries under `media` and under `images`, `POST_POLLS_MAX` (5) polls, `POLL_OPTIONS_MAX` (20) options a poll. The `reach` of a post and of a calendar event is the declared `InstitutionReachDto` (`spaces/institution-reach.dto.ts`, at most `MAX_REACH_SPACES` = 64 spaces, 129 leaves): an empty list or an unknown public is answered by `resolveInstitutionReachWrite` with its typed code, a wrong type is a generic 400 (`institution-reach.pipe.spec.ts`). Other caps: `ReorderMembersDto.userIds` 1000, `AddPartnershipCodesDto.codes` 500, `VotePollDto.optionIds` 50, `requiredTags` 50 (a spec per cap in `array-bounds.dto.spec.ts`).
- **A scalar field declared only to keep it on the `whitelist: true` allowlist carries `@IsOptional()` alone**, so the handler keeps its own typed 400 (a property with no decorator is stripped). A purge item is two leaves, so the reel purge, which also carries `reason`, is capped at 499 items (`REEL_PURGE_ITEMS_MAX`) and the social client batches at `PURGE_BATCH_SIZE` = 499 (`internal-bodies.dto.spec.ts`, `lydia-bodies.dto.spec.ts`, `reel-media.batch.spec.ts`).
- **A body typed by an INTERFACE or an inline literal is invisible**: the type erases to `Object` at runtime, so the global `ValidationPipe` neither whitelists nor bounds it and the guard lists it `untyped`. Declare a class, and import it as a value (`import { X }`, never `import type`, which erases the metadata too). The channel routes carry one cap per array, declared with `BoundedArray` (`common/loose-body.ts`): the cap is checked only when the value IS an array, so a wrong type and a count between a handler's own bound and the ceiling reach the handler and its typed refusal (`DUPLICATE_UUIDS_INVALID`, `MEDIA_IDS_INVALID`), never the pipe's generic 400; `NestedIfObject` does the same for a nested object. Caps sit at the leaf budget, not at a product rule (a message is never refused for its mentions: the service truncates at 500, the DTO stops at 880, where the host's own refusal begins): `CHANNEL_ORDER_IDS_MAX` 1000, `CHANNEL_ACCESS_USER_IDS_MAX` 997, `CHANNEL_MENTION_IDS_MAX` 880, `CHANNEL_POLL_OPTIONS_MAX` 100, `CHANNEL_VOTE_OPTIONS_MAX` 1000 (`channel-bodies.dto.spec.ts`).
- **Scalar-only internal bodies** (the Lydia cashier and enrolment routes, the profile notifications, the legacy cotisation claim: `internal/internal-lydia-bodies.dto.ts`) carry `@IsOptional()` on every field and no array, so the class only declares the properties for the whitelist and the guard (at most eight leaves); each handler keeps its typed 400 (`internal-lydia-bodies.dto.spec.ts`).
- **The partnership codes cap is one number for both sides**: `libs/contracts/partnership-codes.json`; server DTO and client each keep it as a constant that a spec pins to that file; the client sends a longer paste in chunks and reports a partial add by its error type.

## The guard (NestJS apps)

`apps/<app>/src/request-body-leaves.spec.ts` (the same file in `social-service`, `core-service`, `media-service` and `chat-delivery-service`, kept identical by `.github/scripts/tests/request-body-leaves-copies.test.mjs`, run by `make test-ci-scripts`) walks the app's module graph, finds every `@Body()` type and computes from the class-validator and class-transformer metadata the MOST leaves a request that passes validation may carry (`@ArrayMaxSize` times the leaves of the element, `@ValidateNested` and `@Type` followed down; a missing `@Type()` falls back to `design:type` so it does not hide leaves). The ceiling is ONE constant, `WAF_BODY_LEAF_LIMIT`.

- **An array without `@ArrayMaxSize`, or an object with no declared shape, is unbounded, and unbounded fails** like an over-limit body. A body typed inline or as `unknown` is `untyped`: listed, not failed.
- **A ratchet, not a wall** (`request-body-leaves.baseline.json`): debts that existed when the guard landed are recorded with their reason, a NEW one fails, and an entry no longer true fails too, so the file only shrinks. An `over` entry (`{ leaves, reason }`) records a DTO's worst case today: it may not grow, and a lower real count must be written back. `exemptProperties` names a property deliberately beyond the ceiling and why.
- Two controls prove the walk finds bodies at all and measures a hand-built DTO, so a guard that silently measures nothing fails.
- Remaining debts (for example `CreateSpaceDto`, up to 1930 leaves: the fix is moving the hours onto the availability `PUT`) are burned down by [waf-body-ceiling-debts](../backlog.d/server-hardening-waf-refusals-and-validators.md#p2---burn-down-the-request-bodies-the-waf-guard-records-as-debts).

## The Rust services

| Service | Body extractor | Worst case | Verdict |
| --- | --- | --- | --- |
| `chat-gateway` `POST /api/presence` | `Json<PresenceBody>`, `users: Vec<String>` | `MAX_PRESENCE_USERS` = 999 ids (the question to a service is `{ viewerId, userIds }`, 1 + N leaves) | At the ceiling, passes; a compile-time assertion pins the bound + 1 at 1000 or under; larger is a 400 from us and the client splits |
| `call-service` | none (WebSocket and query only) | no JSON body | Nothing to bound |

Chat WebSocket frames are not HTTP request bodies and the WAF does not count them.

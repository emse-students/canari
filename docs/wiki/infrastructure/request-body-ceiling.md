# A JSON request body may carry at most 1000 leaves (measured 2026-12-09)

**Fact.** The shared host's AppSec WAF (CrowdSec, Coraza rules) refuses with a **403**, before any
service sees the request, a JSON body that flattens to more than **1000 arguments**
(`SecArgumentsLimit`, rule message `too_many_args`). It appeared with the CrowdSec 1.8.2 to 1.8.3
upgrade of the host. We conform to it and do not touch the host
([shared-host rules](../durable-rules-shared-host.md)).
The sibling limit, on the size of a body in bytes, is [host-waf-body-limit](host-waf-body-limit.md).

## The counting rule (measured with curl against the host)

- **Every JSON leaf is one argument**: a number, a string, a boolean, a null. Objects and arrays
  themselves do not count.
- **Exactly 1000 leaves pass, 1001 are refused.**
- Query-string arguments are counted separately from the body.
- The refusal is silent on our side (no log line in any service) and the client answered it as a
  retryable 403, so a refused body retried for ever.

## What it broke, and the fix

`POST /api/minesweeper/challenges/:id/submit` sent the move log as `[{type, x, y, t}, ...]`: four
leaves a move, so a game of 250 moves or more was refused, and a long ranked game never reached the
leaderboard. The submit now carries the log as ONE string, `packedMoves` (one leaf; the packing was shipped the same
day for a size filter, #4661, and also satisfies this ceiling): see
[minesweeper](../frontend/modules/minesweeper.md). The legacy `moves` array is still accepted for old
builds ([legacy-compatibility](../legacy-compatibility.md)); its DTO property is an `exemptProperties`
entry of the guard until that shim goes.

## The guard (NestJS apps)

`apps/<app>/src/request-body-leaves.spec.ts` (the same file in `social-service`, `core-service`,
`media-service` and `chat-delivery-service`, kept identical by
`.github/scripts/tests/request-body-leaves-copies.test.mjs`, run by `make test-ci-scripts`). It walks
the app's module graph, finds every `@Body()` type and computes, from the class-validator and
class-transformer metadata, the MOST leaves a request that passes validation may carry
(`@ArrayMaxSize` times the leaves of the element, `@ValidateNested` and `@Type` followed down). The
ceiling is ONE constant, `WAF_BODY_LEAF_LIMIT`, in that file.

- **An array without `@ArrayMaxSize`, or an object with no declared shape, is unbounded, and unbounded
  fails** exactly as an over-limit body does.
- A body typed inline or as `unknown` cannot be measured (`untyped`): listed, not failed.
- **A ratchet, not a wall** (`request-body-leaves.baseline.json` next to the spec): the debts that
  existed the day the guard landed are recorded with the reason, a NEW one fails the build, and an entry
  that is no longer true fails too, so the file only shrinks. `exemptProperties` names a property that is
  deliberately beyond the ceiling and why (today only the legacy `SubmitMinesweeperDto.moves`).
  An `over` entry records the DTO's worst case TODAY (`{ leaves, reason }`): it may not grow, and a lower
  real count must be written back. A nested DTO is followed through its `@Type()`, else its
  `design:type`, so a missing `@Type()` does not hide its leaves.
- Two controls in the spec prove the walk finds bodies at all and that it measures a hand-built DTO, so
  a guard that silently measures nothing fails.

**Found by the first run.** `SetPosterEntriesDto` (500 entries of three fields, 1500 leaves) is baselined as an `over`
entry with reason "shaped by #4674": that change chunks the poster writes on the client under a body budget guard, and the
poster DTO is its to shape. `CreateSpaceDto` (up to 1930: 200 availability
lines plus 50 questions) is baselined as a real debt; the fix is moving the hours onto the availability
`PUT`. The unbounded and untyped bodies are baselined too and burned down by the backlog entry (2026-12-15: five bounded in social-service, `ReorderMembersDto.userIds` 1000, `AddPartnershipCodesDto.codes` 500, `VotePollDto.optionIds` 50, `requiredTags` 50 on the product create and update bodies; a spec per cap in `array-bounds.dto.spec.ts`)
[waf-body-ceiling-debts](../backlog.d/server-hardening-waf-refusals-and-validators.md#p2---burn-down-the-request-bodies-the-waf-guard-records-as-debts).

**2026-12-17: the post, poll and event bodies are bounded** (eleven `unbounded` lines left the baseline). A post
body carries at most `POST_ATTACHMENTS_MAX` (10) entries under `media` and under `images` each, `POST_POLLS_MAX`
(5) polls, `POLL_OPTIONS_MAX` (20) options a poll; the composers send one poll of at most 10 options and
at most 10 attachments. The `reach` of a post and of a calendar event is the declared `InstitutionReachDto`
(`spaces/institution-reach.dto.ts`, at most `MAX_REACH_SPACES` = 64 spaces, 129 leaves) instead of a free object;
its fields are optional there, so an empty list, a missing field or an unknown public is still answered by
`resolveInstitutionReachWrite` with its typed code; a wrong TYPE (a non-array, a non-string, more than 64 spaces)
is a generic 400 from the validation pipe, a shape no client sends (`institution-reach.pipe.spec.ts`). Specs: `array-bounds.dto.spec.ts`.

**2026-12-20: `SetPosterEntriesDto` is bounded at `POSTER_ENTRIES_MAX` = 333** (three leaves an entry, so 999;
it was 500 and 1500 leaves). Since 1.11.0 the client sends the list in chunks of 330 (`chunkForLeafBudget`); an older build already met the WAF wall above 333 entries, so nothing regresses; its `over` line left the baseline.

**2026-12-22: 31 untyped bodies are declared** (25 in media-service, 6 Lydia routes in core-service). Each DTO field carries `@IsOptional()` alone when it is a scalar: the handler keeps its own typed 400, and the decorator only keeps the property on the `whitelist: true` allowlist (a property with no decorator is stripped). The arrays carry `@IsArray()` and `@ArrayMaxSize`. A purge item is two leaves, so 500 items is exactly 1000; the reel purge also carries `reason`, so its cap is 499 (`REEL_PURGE_ITEMS_MAX`) and the social client batches at `PURGE_BATCH_SIZE` = 499 - it sent 500 and 1001 leaves before. Specs: `internal-bodies.dto.spec.ts`, `lydia-bodies.dto.spec.ts`, `reel-media.batch.spec.ts`.

**The partnership codes cap is one number for both sides**: `libs/contracts/partnership-codes.json`. The server
DTO and the client each keep it as a constant that a spec pins to that file, so a drift fails a test; the client
sends a longer paste in chunks of at most that size and reports a partial add by its error type.

**When you add a body DTO**: bound every array (`@ArrayMaxSize`), count the leaves of one element, and
keep the product at or under 1000. A body that must be larger than that is split in the client, or
carried as one compact string like the minesweeper `packedMoves`.

## The Rust services (audit of 2026-12-09)

| Service | Body extractor | Worst case | Verdict |
| --- | --- | --- | --- |
| `chat-gateway` `POST /api/presence` | `Json<PresenceBody>`, `users: Vec<String>` | `MAX_PRESENCE_USERS` = 1000 ids, 1000 leaves; larger is a 400 from us, and the client already splits | At the ceiling, passes. A compile-time assertion now pins the bound at 1000 or under |
| `chat-gateway` audience tests | `Json<serde_json::Value>` | test fake only, never exposed | Not a route |
| `call-service` | none (WebSocket and query only) | no JSON body | Nothing to bound |

The chat WebSocket frames are not HTTP request bodies and the WAF does not count them.

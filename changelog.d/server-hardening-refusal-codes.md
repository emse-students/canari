### Fixed - follows, moderation and mute refusals carry a code; the poster entries body fits the WAF

The refusals of the follow, moderation and mute routes (ten answers that were bare English sentences) now carry a stable code, so a client no longer has to read prose; a bare sentence under `follows/` or `moderation/` fails a test. The poster entries write is capped at 333 entries so its body can never exceed the edge's 1000-leaf wall ([social-service-posts](docs/wiki/services/social-service-posts.md), [request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).

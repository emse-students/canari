### Fixed - the dependency audit is green again: glob 14.0.7 and no more allowlist for npm's old bundled copies

`glob` moves to 14.0.7 in the frontend, social-service and chat-delivery-service (GHSA-qxr8-q827-836c, fixed in 14.0.6). `node:24-alpine` was rebuilt without the vulnerable `brace-expansion` 5.0.9 and `undici` 6.28.0 inside its npm, so their six image-scan allowlist entries no longer cover anything and are deleted, as [cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17) requires.

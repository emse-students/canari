### Fixed - websocket-driver 0.8.3 in chat-delivery-service (GHSA-j7r2-xppq-m353)

The advisory of 2026-12-03 (memory exhaustion from small fragment frames, `<0.8.2`) turned the dependency audit red on every pull request; an `overrides` entry pins the patched driver ([cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).

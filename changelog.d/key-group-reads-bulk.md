### Changed - a cold start reads the key groups of all your communities in one request

`GET /api/channels/workspaces/key-group-reads` carries the roster and the revocation listing of every community, asked by the first roster pass that runs; any removal is still confirmed on the live routes ([audit 3.10](docs/wiki/frontend/weak-network-audit-2026-11-10.md#310-built-2026-12-29---c5-the-key-group-reads-of-a-cold-boot-are-one-request)).

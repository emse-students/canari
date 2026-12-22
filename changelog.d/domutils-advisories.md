### Fixed - dependency audit: domutils 4.0.2 to 4.1.2

Five new advisories against `domutils` (<= 4.0.2) failed the frontend audit on every pull request; the lockfile now resolves the patched 4.1.2, reached through `@humanspeak/svelte-markdown` > `htmlparser2` ([audit](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).

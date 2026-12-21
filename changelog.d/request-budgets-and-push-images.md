### Changed - push pictures ask for their true image name, and three more openings have a request budget

A notification's association logo is now fetched as `<id>.webp`, like every other public image, so it no longer counts as a dynamic address for the host's crawl protection. The feed, the community opening and the settings lists now have a test that caps the distinct addresses they ask for ([decision](docs/wiki/decisions/2026-12-17/request-bursts.md)).

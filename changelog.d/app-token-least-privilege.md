### Changed - each App token the pipeline mints now carries only the permissions its step needs

The release `bump`, `land` and `notes` mints were narrowed to `contents: write`, and a test fails on any mint naming no permission, so a new one cannot inherit the whole installation ([cicd](docs/wiki/cicd.md#the-app-token-is-minted-per-step-with-the-permissions-that-step-needs-2026-12-20)).

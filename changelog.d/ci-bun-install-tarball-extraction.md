### Fixed - CI installs no longer die after a 5-minute stall with "Fail extracting tarball" (bun 1.4.0 -> 1.4.5)

Nine jobs on 2026-12-02 and 2026-12-03 hung inside `bun install` for 5 to 9 minutes, then failed with `Fail extracting tarball` or `Integrity check failed`; a rerun passed each time. Bun 1.4.0 mislabels a cut-short download and does not retry it; 1.4.5 does. Evidence and the refuted candidates: [cicd](docs/wiki/cicd.md#bun-install-stalls-then-fails-with-fail-extracting-tarball-2026-12-03).

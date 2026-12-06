### Fixed - the nightly's open code-scanning alerts and the cross-spawn advisory

Eight CodeQL alerts (import order before `vi.mock`, a dead initial value, a promise compared by identity, a returnless action read in a test, a `void` over an always-promise call) are fixed in code, none dismissed. The four services override `cross-spawn` to `^7.1.1` (GHSA-w3gc-668g-rf8f, high, full closure only) and `minimatch` to `^11.0.10` ([audit](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).

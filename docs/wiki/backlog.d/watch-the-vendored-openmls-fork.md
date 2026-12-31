## P3 - the vendored openmls fork is on no upstream watch

target: 1.12.6

`frontend/mls-core/patches/openmls` (openmls 0.9.2, three `CANARI PATCH` hunks, [why](../protocols/late-add-commit-lifetime.md))
is a vendored fork, and `.github/scripts/vendored-upstream-report.sh` only watches
`frontend/src-tauri/patches/<crate>` entries that carry an exact `=` pin. So an upstream openmls
release (a security fix included) would reach nobody. Teach the report a second shape: a fork whose
path is `../mls-core/patches/<crate>` and whose version is compared with the `mls-core` requirement
instead of a pin, plus its fixture case in `vendored-upstream-report.test.sh`. Until then a rebase
is by hand.

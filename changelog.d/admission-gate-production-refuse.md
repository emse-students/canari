### Changed - the admission gate runs at `refuse` in production

Production was switched from `count` to `refuse` on 2026-12-22 after the readings (no `gate-%` row since `1.12.1`, dev and rig clean); one log read on 2026-12-29 closes it ([the design page](docs/wiki/protocols/admission-fix-forward-slice-5.md)).

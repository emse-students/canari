### Fixed - the visual diff's first picture no longer waits on every compositor stage

The shooter dropped `--run-all-compositor-stages-before-draw`, the last harness flag that could stall a capture after the quiet flags did not ([demo-mode](docs/wiki/frontend/demo-mode.md#the-stall-survived-the-quiet-flags-and-the-chrome-tail-named-nothing-2026-12-23)).

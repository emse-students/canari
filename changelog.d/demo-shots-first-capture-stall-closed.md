### Fixed - the visual-diff shooter no longer stalls on its first picture

The first picture after the PIN unlock never answered on about one CI run in six; dropping
`--run-all-compositor-stages-before-draw` (#5235) ended it, 25 consecutive passes since
([demo-mode](docs/wiki/frontend/demo-mode.md#closed-the-stall-ended-with---run-all-compositor-stages-before-draw-2026-12-24)).

### Fixed - an honest Minesweeper win left idle for hours is no longer refused as `impossible_travel_slope`

The time-on-distance slope now leaves out gaps over 10 s: a pause dragged the least-squares line negative (a 2 h 6 min win of 365 moves
read -8338 ms a cell). See [the rule](docs/wiki/frontend/modules/minesweeper.md#cheat-evidence-pace-odds-and-a-trap-owner-2026-12-02).

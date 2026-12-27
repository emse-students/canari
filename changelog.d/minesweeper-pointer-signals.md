### Added - Minesweeper reads how the mouse moved, in observe-only mode

A ranked win now carries a small summary of how the trusted mouse moved (hold time, press pressure, merged samples, path straightness, speed peak), and the server logs the tells a script leaves. It never refuses or marks a win: it collects the evidence before any rule is allowed to ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#how-the-pointer-moved-2026-12-27)).

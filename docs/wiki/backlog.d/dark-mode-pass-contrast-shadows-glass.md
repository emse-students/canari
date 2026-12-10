## P2 - A dedicated dark-mode pass: contrast, shadows, glass

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner decision 2026-12-09 ([decision](../decisions/2026-12-09/dark-mode-pass-in-1-10-0.md)): one
pass over dark mode in `1.10.0` covering contrast, shadows and glass, with before and after screenshots
shown to the owner. Measure contrast against the tokens of `app.css` first; any isolated dark-contrast
fix waits for and joins this pass.

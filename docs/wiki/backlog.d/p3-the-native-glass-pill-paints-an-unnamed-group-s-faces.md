## P3 - The native glass pill draws an unnamed group's faces, not its first face only

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

From the review of #4655. `avatarBitmap.ts` (~104-130, `renderedAvatarPng`) rasterises only the FIRST face of an unnamed group, so the native glass pill disagrees with the header. Paint the `[data-unnamed-group-face]` stack with the surface ring, with a test, and update the decision [unnamed-group-is-drawn-by-its-members-everywhere](../decisions/2026-12-09/unnamed-group-is-drawn-by-its-members-everywhere.md) to say the native pill shows it from `1.10.1`. A phone reading is owed (the iPhone).

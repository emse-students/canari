## P3 - section backdrops: bench readings (Discussions scroll, iPhone top-bar glass, iOS Reduce Transparency)

target: 1.12.6

Nothing is left to build ([section-backdrops](../frontend/section-backdrops.md)). The Feed was read on the Mi 9T on
2026-12-20 ([numbers](../frontend/section-backdrops.md#reading-procedure-for-the-bench-phones-the-lead-next-pre-release)):
13.8 % janky on versus 8.5 % off. Left, all the lead's, on an installed pre-release (this entry is not titled
`Reading owed - `: the reading ceiling of `plan.mjs` is full, so [gate 9](../cicd.md#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11)
does not hold a stable for it):

- A long Discussions thread on the Mi 9T, "Fonds decores" on versus off, the same `gfxinfo` procedure.
- The iPhone 12 pass of the top-bar glass (the procedure on the page above).
- **Reading owed - iOS Reduce Transparency, targeting 1.12.6** (built: the shell pushes UIKit's flag,
  [section-backdrops](../frontend/section-backdrops.md#reduce-transparency-on-ios); the store is unit-tested, the native
  half is verified by compiling only). Procedure, iPhone 12: (1) with Settings > Accessibility > Display & Text Size >
  Reduce Transparency OFF, open the Feed: tinted backdrop and translucent cards are drawn; (2) switch it ON, return to
  the app WITHOUT killing it: backdrop gone, cards opaque; (3) kill and relaunch with it ON: no backdrop from the first
  frame; (4) switch it OFF, return: the backdrop is back. Pass: all four. On a fail read the `[CanariIOS] Reduce
  Transparency published` lines (`pymobiledevice3 syslog live`).

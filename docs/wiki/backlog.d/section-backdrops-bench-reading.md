## P3 - section backdrops: scroll cost on the bench phone, and iOS Reduce Transparency

target: 1.12.3

The backdrops are built ([section-backdrops](../frontend/section-backdrops.md)); what is left:

- The Feed was read on the Mi 9T on 2026-12-20 ([numbers](../frontend/section-backdrops.md#reading-procedure-for-the-bench-phones-the-lead-next-pre-release)):
  13.8 % janky on versus 8.5 % off. Left: a long Discussions thread, setting on versus off, and the
  iPhone 12 pass of the top-bar glass.
- iOS WebKit exposes no `prefers-reduced-transparency` and no bridge reads the Reduce Transparency
  option, so an iPhone with it on still draws the backdrop. A small native message (like
  `canariTheme`) would carry it into `backdropStore.svelte.ts`.

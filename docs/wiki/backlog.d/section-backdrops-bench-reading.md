## P3 - section backdrops: scroll cost on the bench phone, and iOS Reduce Transparency

target: 1.12.0

The backdrops are built ([section-backdrops](../frontend/section-backdrops.md)); what is left:

- The scroll cost was measured in Chrome with a 4x CPU slowdown, never on a phone. Take the Mi 9T
  (the lead's bench phone): scroll the Feed and a long Discussions thread, setting on versus off, and
  count the frames over 33 ms. A visible cost means the layer is promoted or repainted wrongly.
- iOS WebKit exposes no `prefers-reduced-transparency` and no bridge reads the Reduce Transparency
  option, so an iPhone with it on still draws the backdrop. A small native message (like
  `canariTheme`) would carry it into `backdropStore.svelte.ts`.
- The Agenda's motif draws behind its own heading on the Mi 9T (`1.11.2-alpha.4` reading, 2026-12-19:
  a pin outline over the letters of "Agenda des associations"). #5037 kept motifs off the banner and
  the subtitle; the page title needs the same clear zone.

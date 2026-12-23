## P3 - The "Legende" and "Raccourcir" chips overlap on a picked video's thumbnail

target: 1.12.3

Read on dev with `1.12.2-alpha.4` (web, a 1384 px window, 2026-12-22): in the post composer a picked video shows a 110 px thumbnail carrying two chips on its bottom edge, "Legende" (80 px wide, at x 382) and "Raccourcir" (90 px wide, at x 394), measured with `getBoundingClientRect`. They overlap by about 70 px, so each reads as the other's text ("Legendecir") and "Raccourcir" can only be pressed on its last 20 px. The trim itself works ([read](../decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md#the-trim-2026-12-22)). Not read on a phone: the same thumbnail is narrower there.

Fix in the chip row of the composer thumbnail (`MediaTrimChip` beside the caption chip): stack the two chips, or put the trim chip on the top-left corner, then pin the two boxes as disjoint in the component test. Delete this entry when it ships.

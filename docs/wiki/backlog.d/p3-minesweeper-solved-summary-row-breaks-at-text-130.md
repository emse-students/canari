## P3 - the solved Minesweeper summary row breaks at text 130 % on a phone (read 2026-12-02)

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Read on `1.8.5-alpha.5` on the Mi 9T ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)), basics lesson "Les drapeaux automatiques" solved, `font_scale 1.3`: the summary #4358 moved into the bubble draws the lesson-name pill across nearly the whole width, so the title ("Lecon reussie !") is left a column of about 150 px at the right edge, wraps over three lines and is clipped at the bubble's edge, and the "n / total" count is drawn over the first line of the title. It reproduces at the full height (2340) and at two shorter ones (`wm size` 1080x1900, 1080x1650). The board, the legend, the actions-only panel and the last hint under the summary are fine.

**What closes it**: at text 130 % and 100 %, on the Mi 9T and a 360 px emulation, the summary row wraps its pill, title and count onto separate lines (or truncates the pill) with no overlap and no clipped word, for a basics lesson and a pattern lesson; a happy-dom test cannot assert it (no layout), the capture is the gate.


_2026-12-03: the iPhone 12 on `1.8.5-alpha.6` was not read for this row: WKWebView needs the system Text Size, set in Settings, which the iPhone lane did not open._

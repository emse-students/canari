## P3 - a Minesweeper lesson's bottom bar and legend clip their labels at text 130% on a 360 px screen

target: 1.8.5

Read on `1.8.5-alpha.2` ([readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha2-build-100800502-the-minesweeper-lesson-that-fits-the-mode-picker-the-replay-viewer-the-report-notice-the-member-editor)): at `360x640` with `--type-scale` 1.3, "Recommencer" is cut to "ecommencer" in the bar and "Case sure" in the legend loses its last letters, and `chain`'s board region scrolls inside itself. The page itself does not scroll. Cause not investigated: the bar is a fixed `h-20` row of three cells, so the label needs a wrap or a smaller step.

**What closes it**: the same capture (`capture.mjs`, 34 lessons) shows no clipped label at 130% on `360x640`, which a happy-dom test cannot assert (no layout): the capture itself is the gate.

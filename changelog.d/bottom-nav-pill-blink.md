### Fixed - the bottom bar no longer blinks when swiping between pages

The active pill faded its background over 300 ms while the glyph's colour flipped at once, so for a few frames the new tab's
glyph vanished and the old one sat pale on yellow. The colour now fades with the background, on the same 200 ms.

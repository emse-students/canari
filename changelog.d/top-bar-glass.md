### Changed - on a phone the status bar and the top header are ONE surface, frosted glass over the section backdrop

The backdrop no longer shows behind the clock and gets cut by a white bar: the strip and the header are a single element, glass on iOS and Android (one line per platform in `topBarSurface.ts`, the bench readings decide), a solid block otherwise ([section-backdrops](docs/wiki/frontend/section-backdrops.md#the-top-bar-one-surface-glass-or-solid)).

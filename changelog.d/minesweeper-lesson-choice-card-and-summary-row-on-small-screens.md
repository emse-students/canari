### Fixed - the Minesweeper lesson keeps its board on a short window, and its solved summary wraps at large text

While the first-choice card is up on a window under 44rem the lesson takes its natural height and the page scrolls, instead of leaving the board 75 px; the solved summary row wraps (truncating pill, a rem floor on the title) instead of clipping the title at text 130 %. Read on `1.8.5-alpha.5`; the capture is the gate ([backlog](docs/wiki/backlog.d/README.md)).

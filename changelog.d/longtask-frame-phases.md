### Changed - the slow-frame log line splits a stall into script, render and layout time

A frame with no attributed script now says whether render or style and layout held the page, and a script in a minified chunk carries its char position ([cold-start](docs/wiki/frontend/cold-start.md)).

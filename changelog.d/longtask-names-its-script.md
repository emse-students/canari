### Changed - the boot stall probe names the script that ran

The web log's `[LONGTASK]` probe now also reports slow frames with the longest scripts of each (long-animation-frame attribution, Chromium), so the ~2.5 s stall after the restore seeds its rows can be attributed from one log instead of a profile. See [cold-start](docs/wiki/frontend/cold-start.md).

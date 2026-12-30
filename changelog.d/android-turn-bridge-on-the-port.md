### Changed - the turn's draw-hold reports ride the message port (built, awaiting its Mi 9T measurement)

`canariTurn` is now `canariBridge.postMessage` from the scripts the shell runs, the last `addJavascriptInterface` of the page bridges; a `CANARI_TURN_LEGACY=1` build keeps the old path so both medians are read on one phone ([mobile](docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25), [acceptance](docs/wiki/frontend/screen-orientation.md#a-turn-shows-no-stale-frame-2026-11-15)).

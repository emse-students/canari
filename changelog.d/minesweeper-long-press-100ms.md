### Changed - Minesweeper quality of life: a faster long press, no double-click flag flicker

The secondary click on a finger now fires after 100 ms (was 350), and the settings slider goes down to 100 ms (was 150) ([minesweeper](docs/wiki/frontend/modules/minesweeper.md)).

A double click on one cell no longer puts a flag on and straight off: a second flag toggle of the same cell within 150 ms is ignored (and never reaches the move list).

A chord (opening around a number, or flagging its mines) now fires on the touch itself, with the whole board in view, instead of waiting for the release or a long press.

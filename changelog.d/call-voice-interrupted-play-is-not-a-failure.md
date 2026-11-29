### Fixed - a call's voice start interrupted by a pause is no longer logged as a failure

`[Call] voice did not start ... interrupted by a call to pause()` was written when a newer start or a closing call surface aborted the pending `play()` and the voice then played; the abort is now told by state (a newer start, a paused element) and an abort nothing explains is still said ([calls](docs/wiki/frontend/modules/calls.md)).

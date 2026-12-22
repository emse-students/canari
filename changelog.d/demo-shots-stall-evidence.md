### Fixed - the visual-diff screenshot stall now reports what still answers

`Visual diff - shoot` still stalled on its first picture after the PIN unlock (about one run in six, phone launches, main's own build too) with the page visible, focused and drawing frames. A stalled capture now also reports which DevTools calls still answer (layout, browser, a second capture, a capture without the compositor surface) and Chrome's own log tail, so the next stall names the layer ([found](docs/wiki/frontend/demo-mode.md#the-screenshot-that-never-answers-survives-the-frame-proof-2026-12-22)).

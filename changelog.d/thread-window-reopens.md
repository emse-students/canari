### Changed - a long thread gives its rows back when you return to the bottom

Scrolling up through a long conversation kept every row passed mounted for good (about 0.13 MB each). Back at the newest
message the thread now drops back to its entry window, with no jump
([chat-thread-render-window](docs/wiki/frontend/modules/chat-thread-render-window.md#the-render-window)).

### Fixed - three things that made a weak network worse

A pending pull whose response head never came is asked again at the same size before the page is halved (a black-holed link added about 50 s on a mailbox of a few rows); concurrent roster loads of one group share one run, so one transport failure logs one line instead of up to twelve; the chat pane reads a null `from` on the first navigation of a cold start explicitly ([weak links](docs/wiki/frontend/offline-and-weak-network.md)).

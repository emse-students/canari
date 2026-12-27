### Fixed - the native chat socket no longer drops its first frames, or keeps a dead writer

The vendored websocket plugin held every send behind one lock, dropped frames read before the page listened (the connect-time welcome drain among them), retired a writer only on a clean close and logged a failed connect twice. Frames are now held until the page listens, each writer has its own lock, a connection is released when its read ends or its window is destroyed, and a failed connect is one WARN, not two ([mobile](docs/wiki/frontend/mobile.md#the-native-socket-races-ipv6-and-ipv4)).

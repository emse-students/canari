### Fixed - a ranked win could not be submitted when its move log was long

A filter in front of the service refused the 20-40 KB JSON body of a ranked win with a 403, so the win never reached
the server and the client dropped it. The log is now sent packed (about a tenth of the size) and unpacked by the server;
older builds' plain log is still accepted. See [the log on the wire](docs/wiki/frontend/modules/minesweeper.md).

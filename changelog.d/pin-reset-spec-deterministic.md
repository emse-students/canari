### Fixed - the pin-reset integration spec no longer fails on a loaded CI box

Its lock waits ended after a count of reads (a clock); they now end when the waiting operation settles, a proof ([testing-methodology](docs/wiki/testing-methodology.md)).

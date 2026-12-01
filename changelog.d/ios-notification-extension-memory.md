### Fixed - the iPhone notification extension is no longer killed for memory on a large MLS state, and a refused key package round no longer leaves fifty private bundles behind

The extension maps `mls.bin` and loads it once, borrowed and without the key packages it never reads (the load refuses to be written), and logs its footprint at every stage; a round whose fallback is not published forgets the pool it never sent. Measured cause and numbers in [mobile](docs/wiki/frontend/mobile.md#the-extensions-memory-budget-2026-12-01).

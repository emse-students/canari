### Fixed

- A device whose pool of one-time key packages is refused before anything is stored no longer keeps their private halves, so a repeating refusal cannot grow the local state ([key package pool](docs/wiki/protocols/key-package-pool.md#a-pool-never-sent-is-forgotten-2026-12-01)).

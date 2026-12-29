### Fixed - the phone's foreground checkpoint can no longer overwrite what a background engine wrote

`mls.bin` now carries a generation token: the app's checkpoint is refused (typed, logged, answered by re-reading the file) when a background engine wrote the file since the app last read it, instead of erasing that engine's same-epoch ratchet advance. The two recovery retries that never ended (`peer-unresolved`, an unreadable device seat) are also counted from durable state and reported. See [the write token](docs/wiki/protocols/mls-state-write-token.md).
